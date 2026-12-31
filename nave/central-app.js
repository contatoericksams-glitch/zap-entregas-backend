"use strict";
const $=id=>document.getElementById(id);
const api="/central/api/";
let tab="motoristas",page=0,more=false,busy=false,currentDriver=null,serial=0;
let dashboardSession=null;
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
function clearSensitive(){ $("email-code").value=""; }
function showLogin(){
  clearIncident();$("incident-box").hidden=true;
  serial++;
  clearSensitive();dashboardSession=null;currentDriver=null;
  $("login").hidden=false;$("code").hidden=true;$("dashboard").hidden=true;$("logout").hidden=true;
  $("results").replaceChildren();$("detail").hidden=true;$("driver-heading").textContent="Revisão documental";$("driver-info").textContent="";$("documents").replaceChildren();$("vehicles").replaceChildren();$("driver-decision").replaceChildren();
}
function showCode(){
  clearSensitive();$("login").hidden=true;$("code").hidden=false;$("email-code").focus();
}
async function authenticated(data){
  dashboardSession=data;clearSensitive();
  $("login").hidden=true;$("code").hidden=true;$("dashboard").hidden=false;$("logout").hidden=false;
  $("dispatch-state").textContent=data.dispatchEnabled?"Despacho configurado":"Despacho desativado";
  $("dispatch-state").className="pill "+(data.dispatchEnabled?"ok":"warn");
  $("credential-state").textContent=data.platformCredentialVerified?"Credenciamento registrado":"Credenciamento não confirmado";
  $("credential-state").className="pill "+(data.platformCredentialVerified?"ok":"warn");
  for(const b of $("tabs").querySelectorAll("button[data-tab]"))b.hidden=Boolean(data.temporary&&b.dataset.tab!=="inscricoes");
  $("temporary-guard").hidden=!data.temporary;
  tab=data.temporary?"inscricoes":"ao-vivo";page=0;await loadTab();
}
$("login-form").addEventListener("submit",async ev=>{
  ev.preventDefault();const form=ev.currentTarget,button=form.querySelector("button");button.disabled=true;
  const email=$("email").value.trim();
  try{await request("codigo",{body:{email}});showCode();say("Se o e-mail estiver autorizado, você receberá o código.",true);}
  catch(e){say(statusText(e));}finally{button.disabled=false;}
});
$("code-back").addEventListener("click",()=>{showLogin();say("");});
$("code-form").addEventListener("submit",async ev=>{
  ev.preventDefault();const button=ev.currentTarget.querySelector("button");button.disabled=true;
  const code=$("email-code").value.trim();$("email-code").value="";
  try{await request("codigo/verificar",{body:{code}});say("");await authenticated(await request("sessao"));}
  catch(e){say(statusText(e));if(e.status===429)showLogin();}
  finally{button.disabled=false;}
});
async function logout(){
  clearSensitive();
  try{await request("sair",{body:{}});showLogin();say("Sessão encerrada.",true);}
  catch(e){showLogin();say("O painel local foi fechado, mas o encerramento no servidor não pôde ser confirmado. Feche o navegador se estiver em um dispositivo compartilhado.");}
}
$("logout").addEventListener("click",logout);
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
  corridas:["Corridas, pagamentos e repasses","Somente corridas comerciais registradas. Não são exibidos endereços ou mensagens dos passageiros. O passageiro paga o motorista direto. O recibo registra esse pagamento."],
  auditoria:["Histórico de revisão","Mudanças de estado registradas pela base, com identificador do responsável e data/hora."],
  "taxa-zero":["Taxa zero do dia","As vagas do dia são calculadas uma vez e ficam registradas. Mudar vagas ou horas vale para o próximo cálculo, não reabre o dia já gravado."],
  "ao-vivo":["Motoristas ao vivo","Posição e situação dos motoristas, atualizadas sozinhas."],
  diaria:["Cobrança da diária","A cobrança começa desligada. Quem tem taxa zero no dia não paga. A confirmação do comprovante fica registrada."]
};
function recordTitle(name,detail,status,action){
  const box=el("article",null,"record"), line=el("div",null,"row"), left=el("div");
  left.append(el("h3",name),el("small",detail));line.append(left);
  if(status!=null)line.append(el("span",label(status),"pill"));if(action)line.append(action);
  box.append(line);return box;
}
function exceptionLabel(until){
  if(!until)return "";
  const day=new Date(until).toLocaleDateString("pt-BR",{timeZone:"America/Sao_Paulo"});
  return "Aprovado por exceção até "+day;
}
function driverRow(row){
  const box=recordTitle(row.display_name+" · "+(row.driver_code||"Sem código"),
    "Enviado em "+date(row.submitted_at)+(row.own?" · Seu próprio cadastro (somente leitura)":""),
    row.status,control("Abrir revisão",()=>openDriver(row.user_id)));
  if(row.exception_until)box.append(el("small",exceptionLabel(row.exception_until)));
  return box;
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
  const method=row.requested_payment_method==="CASH"?"Dinheiro ao motorista":row.requested_payment_method==="PIX_DRIVER"?"Pix ao motorista":(row.requested_payment_method||"Forma não definida");
  box.append(el("small","Pagamento: "+(row.direct_payment?"Confirmado pelo motorista: "+money(row.direct_payment.amount_cents)+" em "+date(row.direct_payment.confirmed_at)+" · pago direto ao motorista":p?(p.confirmed?"Confirmado pelo provedor: "+money(p.amount_cents)+" em "+date(p.confirmed_at):"Não conciliado ("+label(p.status)+")"):"Aguardando o motorista confirmar o recebimento")+" · "+method));
  box.append(el("small","Recibo: "+label(row.receipt_state)));
  box.append(el("small","Repasse: "+(row.payout_status==="awaiting_financial_reconciliation"?"Aguardando apuração financeira; nenhum repasse confirmado neste painel.":"Sem valor elegível confirmado nesta corrida.")));
  if(row.platform_fee_cents)box.append(el("small","Taxa da plataforma nesta corrida: "+money(row.platform_fee_cents)));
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
  for(const row of data.assignments||[])box.append(recordTitle((row.display_name||"Cadastro")+" · "+(row.driver_code||""),"Posição "+row.rank+" · "+hoursText(row.previous_online_seconds)+" no dia anterior"+(row.last_zero_fee_day?" · última taxa zero "+row.last_zero_fee_day:" · ainda não teve taxa zero"),"Taxa zero"));
  box.append(el("h3","Horas online hoje"));
  if(!data.hours?.length)box.append(el("p","Nenhum motorista aprovado.","muted"));
  for(const row of data.hours||[])box.append(recordTitle((row.display_name||"Cadastro")+" · "+(row.driver_code||""),hoursText(row.online_seconds)+(row.assigned?" · taxa zero hoje":" · diária do dia")));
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
  const live=tab==="ao-vivo";
  document.body.classList.toggle("live-mode",live);
  $("live-root").hidden=!live;$("tab-card").hidden=live;
  if(!live){stopLive();closeDrawer();}
  $("results").replaceChildren(el("p","Carregando…","muted"));$("next").disabled=true;$("prev").disabled=true;
  try{
    const d=await request(tab+"?page="+page);
    if(run!==serial||!dashboardSession)return;
    more=d.hasMore;$("page").textContent="Página "+(page+1);
    if(tab==="taxa-zero"){$("results").replaceChildren(zeroFeeView(d));$("prev").disabled=true;$("next").disabled=true;return;}
    if(tab==="diaria"){$("results").replaceChildren(dailyFeeView(d));$("prev").disabled=true;$("next").disabled=true;return;}
    if(tab==="ao-vivo"){renderLive(d);return;}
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
  if(busy||!dashboardSession||(!currentDriver&&!drawerDriver))return;
  if(!window.confirm((status==="approved"?"Confirmar aprovação? ":"Confirmar rejeição? ")+rule+"\nEsta decisão será registrada na auditoria."))return;
  busy=true;
  try{await request("revisao/"+kind+"/"+id,{body:{status,reviewed:true}});say("Revisão registrada.",true);if(drawerDriver)await openDrawer(drawerDriver);else await openDriver(currentDriver);}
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
function defaultExpiryDay(){
  const day=new Date(Date.now()+30*86400000);
  return day.toLocaleDateString("en-CA",{timeZone:"America/Sao_Paulo"});
}
function maxExpiryDay(){
  const day=new Date(Date.now()+90*86400000);
  return day.toLocaleDateString("en-CA",{timeZone:"America/Sao_Paulo"});
}
function openException(id,data){
  const missing=(data.required||[]).filter(item=>item.document?.review_status!=="approved");
  $("exception-missing").textContent=missing.length?"Faltam: "+missing.map(item=>item.label).join("; ")+".":"Nenhum documento obrigatório pendente; falta a aprovação do veículo.";
  $("exception-app-warning").hidden=!missing.some(item=>item.type==="passenger_accident_insurance");
  $("exception-reason").value="";
  $("exception-expiry").value=defaultExpiryDay();
  $("exception-expiry").min=defaultExpiryDay()===maxExpiryDay()?defaultExpiryDay():new Date(Date.now()+86400000).toLocaleDateString("en-CA",{timeZone:"America/Sao_Paulo"});
  $("exception-expiry").max=maxExpiryDay();
  $("exception-dialog").hidden=false;
  $("exception-dialog").dataset.driver=id;
}
$("exception-cancel").addEventListener("click",()=>{$("exception-dialog").hidden=true;});
$("exception-confirm").addEventListener("click",async()=>{
  const id=$("exception-dialog").dataset.driver, reason=$("exception-reason").value.trim(), expires=$("exception-expiry").value;
  if(reason.length<8){say("Informe um motivo com pelo menos 8 caracteres.");return;}
  busy=true;
  try{await request("motoristas/"+id+"/excecao",{body:{reason,expires,reviewed:true}});$("exception-dialog").hidden=true;say("Exceção registrada.",true);if(drawerDriver)await openDrawer(id);else await openDriver(id);}
  catch(e){if(e.status===401||e.status===403)showLogin();say(statusText(e));}
  finally{busy=false;}
});
async function revokeException(id){
  if(!window.confirm("Revogar a exceção? O motorista deixa de receber corridas se os documentos ainda não estiverem aprovados."))return;
  busy=true;
  try{await request("motoristas/"+id+"/excecao/revogar",{body:{reviewed:true}});say("Exceção revogada.",true);if(drawerDriver)await openDrawer(id);else await openDriver(id);}
  catch(e){if(e.status===401||e.status===403)showLogin();say(statusText(e));}
  finally{busy=false;}
}
async function openDriver(id){
  if(!dashboardSession)return;
  currentDriver=id;$("detail").hidden=false;$("driver-heading").textContent="Carregando cadastro…";
  $("driver-info").textContent="";$("documents").replaceChildren();$("vehicles").replaceChildren();$("driver-decision").replaceChildren();
  try{
    const data=await request("motoristas/"+id);if(currentDriver!==id||!dashboardSession)return;
    const p=data.profile;
    $("driver-heading").textContent=p.display_name+" · "+(p.driver_code||"Cadastro");
    $("driver-info").textContent=label(p.status)+" · Envio "+date(p.submitted_at)+(p.exception_until?" · "+exceptionLabel(p.exception_until):"")+(p.own?" · Seu cadastro: somente outro responsável independente pode revisar.":"");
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
    if(dashboardSession?.master&&!p.own&&!ready){
      if(p.exception_until){
        decision.append(el("p",exceptionLabel(p.exception_until),"guard"));
        decision.append(control("Revogar exceção",()=>revokeException(id),"quiet negative"));
      }else{
        decision.append(control("Aprovar como administrador master",()=>openException(id,data),"primary"));
      }
    }
    $("detail").scrollIntoView({behavior:"smooth",block:"start"});
  }catch(e){if(currentDriver!==id)return;if(e.status===401||e.status===403)showLogin();say(statusText(e));}
}
let liveTimer=null,liveFilter="all",liveSortHours=true,drawerDriver=null,livePane="map",ridePage=0,rideMore=false,rideQuery="",rideLoading=false;
const silhouette='<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="3.2"></circle><path d="M5.5 19c.8-3.2 3.2-5 6.5-5s5.7 1.8 6.5 5"></path></svg>';
function stopLive(){if(liveTimer){clearInterval(liveTimer);liveTimer=null;}}
function closeDrawer(){
  drawerDriver=null;
  document.querySelector(".live-drawer-backdrop")?.remove();
  document.querySelector(".live-drawer")?.remove();
}
function hoursCompact(seconds){
  const total=Math.max(0,Math.floor(Number(seconds)||0));
  return Math.floor(total/3600)+"h"+String(Math.floor((total%3600)/60)).padStart(2,"0");
}
function seenLabel(iso){
  if(!iso)return "—";
  const min=Math.max(0,Math.floor((Date.now()-Date.parse(iso))/60000));
  if(min<1)return "agora";
  if(min<60)return "há "+min+" min";
  return "há "+Math.floor(min/60)+" h";
}
function feeLabel(status){
  return {zero_fee:"Taxa zero",daily_paid:"Diária paga",daily_pending:"Diária pendente",billing_off:"Cobrança desligada"}[status]||status;
}
function statusLabel(row){
  if(row.vacant)return "Vaga disponível";
  if(row.status==="review")return "Em análise";
  if(row.liveStatus==="on_ride"||row.status==="on_ride")return "Em corrida";
  if(row.liveStatus==="free"||row.status==="free")return "Livre";
  return "Offline";
}
function avatarNode(row,gray){
  if(row.vacant){const box=el("span",null,"live-avatar gray");box.innerHTML=silhouette;return box;}
  const img=el("img");img.alt="";img.src=api+"ao-vivo/"+encodeURIComponent(row.id)+"/foto";
  if(gray)img.classList.add("gray");
  img.addEventListener("error",()=>{const box=el("span",null,"live-avatar"+(gray?" gray":""));box.innerHTML=silhouette;img.replaceWith(box);});
  return img;
}
function metric(icon,label,value){
  const card=el("article",null,"live-metric");
  card.innerHTML=icon;
  const text=el("div");text.append(el("small",label),el("strong",value));
  card.append(text);return card;
}
function project(lat,lng,zoom){
  const scale=256*2**zoom,x=(lng+180)/360*scale,sin=Math.sin(lat*Math.PI/180);
  const y=(0.5-Math.log((1+sin)/(1-sin))/(4*Math.PI))*scale;
  return {x,y};
}
function drawMap(container,points,center,zoom){
  const width=container.clientWidth||320,height=container.clientHeight||280;
  const origin=project(center.lat,center.lng,zoom);
  const left=origin.x-width/2,top=origin.y-height/2;
  container.replaceChildren();
  const startX=Math.floor(left/256),startY=Math.floor(top/256),endX=Math.floor((left+width)/256),endY=Math.floor((top+height)/256);
  for(let x=startX;x<=endX;x++)for(let y=startY;y<=endY;y++){
    const img=document.createElement("img");img.className="tile";img.alt="";
    img.src="https://tile.openstreetmap.org/"+zoom+"/"+x+"/"+y+".png";
    img.style.left=(x*256-left)+"px";img.style.top=(y*256-top)+"px";
    container.append(img);
  }
  for(const point of points){
    if(!Number.isFinite(point.lat)||!Number.isFinite(point.lng))continue;
    const pos=project(point.lat,point.lng,zoom);
    const pin=el("span",null,"live-pin "+(point.kind||"free"));
    pin.style.left=(pos.x-left)+"px";pin.style.top=(pos.y-top)+"px";
    container.append(pin);
  }
}
function renderLive(data){
  const root=$("live-root");
  const summary=data.summary||{};
  root.replaceChildren();
  const page=el("div",null,"live-page");
  const head=el("div",null,"live-head");
  head.append(el("h1","Motoristas ao vivo"));
  const updated=el("div",null,"live-updated");updated.append(el("span",null,"live-dot"),el("span","Atualizado agora"));
  head.append(updated);page.append(head);
  const metrics=el("div",null,"live-metrics");
  metrics.append(
    metric('<svg viewBox="0 0 24 24"><path d="M3 12h3l2-5 3 10 2-5h8"/></svg>',"Online agora",String(summary.online||0)),
    metric('<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.2"/><path d="M12 4v2M12 18v2M4 12h2M18 12h2"/></svg>',"Em corrida",String(summary.onRide||0)),
    metric('<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M8 12h8"/></svg>',"Livres",String(summary.free||0)),
    metric('<svg viewBox="0 0 24 24"><path d="M4 8h16v3a2 2 0 0 0 0 4v3H4v-3a2 2 0 0 0 0-4z"/></svg>',"Vagas taxa zero hoje",(summary.zeroFeeRemaining??0)+" de "+(summary.zeroFeeSlots||20))
  );
  page.append(metrics);
  const mobile=el("div",null,"live-mobile-tabs");
  for(const [id,label] of [["rides","Corridas"],["map","Mapa"],["drivers","Motoristas"]]){
    const b=el("button",label);b.type="button";b.dataset.pane=id;if(id===livePane)b.classList.add("active");
    b.addEventListener("click",()=>{livePane=id;board.dataset.pane=id;for(const x of mobile.querySelectorAll("button"))x.classList.toggle("active",x.dataset.pane===id);});
    mobile.append(b);
  }
  page.append(mobile);
  const board=el("div",null,"live-board");board.dataset.pane=livePane;
  const ridesCard=el("section",null,"live-rides-card");
  ridesCard.append(el("h2","Corridas"));
  const search=el("input");search.type="search";search.placeholder="Número, motorista ou placa";search.value=rideQuery;
  search.addEventListener("change",()=>{rideQuery=search.value.trim();ridePage=0;loadRides(list,true);});
  const list=el("div",null,"live-rides");
  list.addEventListener("scroll",()=>{if(list.scrollTop+list.clientHeight>list.scrollHeight-40&&rideMore&&!rideLoading){ridePage++;loadRides(list,false);}});
  ridesCard.append(search,list);
  const mapCard=el("section",null,"live-map-card");
  const map=el("div",null,"live-map");
  const canvas=el("div",null,"live-map-canvas");
  map.append(canvas,el("div","TOLEDO PR","live-city"));
  const legend=el("div",null,"live-legend");legend.innerHTML='<span><i class="free"></i>Livre</span><span><i class="ride"></i>Em corrida</span>';
  map.append(legend);mapCard.append(map);
  const driversCard=el("section",null,"live-list-card");
  driversCard.append(el("h2","Motoristas"));
  driversCard.append(el("p",(data.filled||0)+" de "+(data.rosterSize||30)+" vagas preenchidas","live-filled"));
  const filters=el("div",null,"live-filters");
  for(const [id,label] of [["all","Todos"],["online","Online"],["on_ride","Em corrida"],["offline","Offline"]]){
    const b=el("button",label);b.type="button";if(liveFilter===id)b.classList.add("active");
    b.addEventListener("click",()=>{liveFilter=id;renderLive(data);});
    filters.append(b);
  }
  driversCard.append(filters);
  const table=el("table",null,"live-table");
  table.innerHTML="<thead><tr><th>MOTORISTA</th><th>STATUS</th><th>VISTO POR ÚLTIMO</th><th>HORAS HOJE (DE 6H)</th><th>TAXA</th></tr></thead>";
  const body=el("tbody");
  const rows=(data.drivers||[]).filter(row=>{
    if(liveFilter==="all")return true;
    if(row.vacant)return liveFilter==="offline";
    if(liveFilter==="online")return row.liveStatus==="free"||row.liveStatus==="on_ride";
    if(liveFilter==="on_ride")return row.liveStatus==="on_ride";
    return row.status==="review"||row.liveStatus==="offline"||row.status==="offline";
  });
  if(liveSortHours)rows.sort((a,b)=>(b.onlineSecondsToday||0)-(a.onlineSecondsToday||0));
  for(const row of rows){
    const tr=el("tr");if(row.vacant)tr.classList.add("vacant");
    const who=el("td"),box=el("div",null,"live-who");
    const gray=row.vacant||row.status==="offline"||row.liveStatus==="offline"||row.status==="review";
    box.append(avatarNode(row,gray));
    const names=el("div");names.append(el("strong",row.name),el("small",row.vacant?"Aguardando motorista":[row.vehicle,row.plate].filter(Boolean).join(" · ")||"Sem veículo"));
    box.append(names);who.append(box);
    const status=el("td");status.append(el("span",statusLabel(row),"live-status "+(row.vacant?"vacant":row.status==="review"?"review":row.liveStatus||row.status)));
    const seen=el("td",row.vacant?"—":seenLabel(row.lastSeenAt));
    const hours=el("td",null,"live-hours");
    const goal=(Number(row.hourThreshold)||6)*3600;
    hours.append(el("span",row.vacant?"—":hoursCompact(row.onlineSecondsToday)));
    const bar=el("div",null,"live-bar"),fill=el("i");fill.style.width=row.vacant?"0%":Math.min(100,Math.round((row.onlineSecondsToday||0)/goal*100))+"%";bar.append(fill);hours.append(bar);
    const fee=el("td");if(!row.vacant)fee.append(el("span",feeLabel(row.feeStatus),"live-fee "+row.feeStatus));
    tr.append(who,status,seen,hours,fee);
    if(!row.vacant)tr.addEventListener("click",()=>openDrawer(row.id));
    body.append(tr);
  }
  table.append(body);driversCard.append(table);
  board.append(ridesCard,mapCard,driversCard);page.append(board);root.append(page);
  const points=(data.drivers||[]).filter(d=>!d.vacant&&d.lat!=null).map(d=>({lat:d.lat,lng:d.lng,kind:d.liveStatus==="on_ride"?"on_ride":"free"}));
  requestAnimationFrame(()=>drawMap(canvas,points,data.map?.center||{lat:-24.7136,lng:-53.7431},data.map?.zoom||13));
  ridePage=0;loadRides(list,true);
  stopLive();
  liveTimer=setInterval(()=>{if(tab==="ao-vivo"&&dashboardSession&&!document.hidden)loadTab();},10000);
}
async function loadRides(list,reset){
  if(rideLoading)return;rideLoading=true;
  try{
    const d=await request("ao-vivo/corridas?page="+ridePage+"&q="+encodeURIComponent(rideQuery));
    if(reset)list.replaceChildren();
    rideMore=d.hasMore;
    if(!d.rows.length&&reset)list.append(el("p","Nenhuma corrida registrada.","muted"));
    for(const row of d.rows){
      const b=el("button",null,"live-ride");b.type="button";
      b.append(el("strong","#"+(row.number||String(row.id).slice(0,4))),el("small",date(row.createdAt)),el("small",(row.driverName||"Sem motorista")+(row.plate?" · "+row.plate:"")),el("small",row.route||"Rota não registrada"));
      const pill=el("span",row.statusLabel,"live-status "+(row.statusLabel==="concluída"?"free":row.statusLabel==="cancelada"?"offline":"on_ride"));
      b.append(pill,el("small",money(row.fareCents)));
      b.addEventListener("click",()=>openRideDrawer(row.id));
      list.append(b);
    }
  }catch(e){if(e.status===401||e.status===403)showLogin();}
  finally{rideLoading=false;}
}
function drawerShell(title){
  closeDrawer();
  const back=el("div",null,"live-drawer-backdrop");back.addEventListener("click",closeDrawer);
  const panel=el("aside",null,"live-drawer");
  const close=control("Fechar",closeDrawer,"quiet live-drawer-close");
  panel.append(close,el("h2",title));
  document.body.append(back,panel);
  return panel;
}
async function openRideDrawer(id){
  const panel=drawerShell("Corrida");
  try{
    const d=await request("ao-vivo/corridas/"+id);
    panel.querySelector("h2").textContent="Corrida #"+(d.number||"");
    panel.append(el("p",(d.passengerFirstName||"Passageiro")+" · "+d.statusLabel));
    panel.append(el("p",d.pickup),el("p",d.destination));
    panel.append(el("p",(d.driverName||"Sem motorista")+(d.plate?" · "+d.plate:"")));
    panel.append(el("p",money(d.fareCents)+" · "+d.paymentMethod+(d.payment?" · pago direto ao motorista":"")));
    const map=el("div",null,"live-ride-map"),canvas=el("div",null,"live-map-canvas");map.append(canvas);panel.append(map);
    const pts=[];
    if(d.map?.pickup)pts.push({...d.map.pickup,kind:"free"});
    if(d.map?.destination)pts.push({...d.map.destination,kind:"on_ride"});
    if(d.map?.driver)pts.push({...d.map.driver,kind:"on_ride"});
    requestAnimationFrame(()=>drawMap(canvas,pts,pts[0]||{lat:-24.7136,lng:-53.7431},13));
    panel.append(el("h3","Linha do tempo"));
    for(const item of d.timeline||[])panel.append(el("p",item.label+" · "+date(item.at)));
  }catch(e){panel.append(el("p",statusText(e)));}
}
async function openDrawer(id){
  drawerDriver=id;currentDriver=id;
  const panel=drawerShell("Motorista");
  try{
    const [live,data]=await Promise.all([request("ao-vivo/"+id),request("motoristas/"+id)]);
    if(drawerDriver!==id)return;
    const p=data.profile, row=(live||{});
    const head=el("div",null,"live-who");
    head.append(avatarNode({id},false));
    const names=el("div");names.append(el("strong",p.display_name),el("small",p.phone_masked||"—"));
    head.append(names);panel.append(head);
    const car=(data.vehicles||[])[0];
    panel.append(el("p",[car?.make,car?.model,car?.plate].filter(Boolean).join(" · ")||"Sem veículo"));
    panel.append(el("p","Pix: "+(p.pix_key||"não cadastrada")));
    panel.append(el("p","Hoje: "+hoursText(live.history?.[0]?.onlineSeconds||0)));
    const hist=el("div",null,"live-history");
    for(const item of live.history||[]){const cell=el("div");cell.append(el("small",item.day),el("strong",hoursCompact(item.onlineSeconds)));hist.append(cell);}
    panel.append(hist);
    if(live.billingEnabled&&live.dailyPayment?.status==="pending"){
      panel.append(control("Confirmar pagamento",async()=>{
        try{await request("diaria/"+live.dailyPayment.id+"/decidir",{body:{decision:"confirmed",reviewed:true}});say("Diária confirmada.",true);await openDrawer(id);}
        catch(e){say(statusText(e));}
      },"primary"));
    }
    const canReview=!p.own&&["pending","under_review","rejected"].includes(p.status);
    panel.append(el("h3","Documentos"));
    for(const item of data.required||[]){
      const doc=item.document;
      const box=el("div",null,"record");
      box.append(el("strong",item.label),el("small",doc?label(doc.review_status):"Ausente"));
      if(doc){
        const link=el("a","Ver arquivo","quiet");link.href=api+"documentos/"+encodeURIComponent(doc.id)+"/arquivo";link.rel="noreferrer";
        box.append(link);
        if(canReview&&doc.review_status==="pending")box.append(reviewButtons("documento",doc.id,true,documentRules[item.type]||"Conferi o arquivo."));
      }
      panel.append(box);
    }
    panel.append(el("h3","Veículos"));
    const approvedDocs=new Set((data.required||[]).filter(x=>x.document?.review_status==="approved").map(x=>x.type));
    for(const v of data.vehicles||[]){
      const box=el("div",null,"record");
      box.append(el("strong",v.make+" "+v.model+" · "+v.plate),el("small",label(v.status)));
      if(canReview&&v.status==="pending"){
        const canApprove=approvedDocs.has("vehicle_registration")&&approvedDocs.has("passenger_accident_insurance")&&!(data.vehicles||[]).some(x=>x.id!==v.id&&x.status==="approved");
        box.append(reviewButtons("veiculo",v.id,canApprove,"Conferi placa, CRLV e seguro APP aprovados deste veículo elétrico."));
      }
      panel.append(box);
    }
    const ready=data.documentComplete&&(data.vehicles||[]).filter(v=>v.status==="approved"&&v.powertrain==="electric").length===1;
    if(canReview)panel.append(reviewButtons("motorista",id,ready,"Conferi todos os documentos obrigatórios, veículo, titularidade, vigência e requisitos aplicáveis."));
    if(dashboardSession?.master&&!p.own&&!ready){
      if(p.exception_until){panel.append(el("p",exceptionLabel(p.exception_until),"guard"));panel.append(control("Revogar exceção",()=>revokeException(id),"quiet negative"));}
      else panel.append(control("Aprovar como administrador master",()=>openException(id,data),"primary"));
    }
  }catch(e){panel.append(el("p",statusText(e)));}
}
function dailyFeeView(data){
  const box=el("div"),settings=data.settings||{};
  const form=el("form",null,"card");
  const enabled=el("label","Cobrança da diária");const enabledInput=el("input");enabledInput.type="checkbox";enabledInput.checked=settings.billing_enabled===true;enabled.append(enabledInput);
  const fee=el("label","Valor da diária (centavos)");const feeInput=el("input");feeInput.type="number";feeInput.min="0";feeInput.value=String(settings.daily_fee_cents||2000);fee.append(feeInput);
  const pix=el("label","Chave Pix da NAVE");const pixInput=el("input");pixInput.value=settings.nave_pix_key||"";pix.append(pixInput);
  form.append(enabled,fee,pix,control("Salvar",async()=>{
    try{await request("diaria",{body:{billingEnabled:enabledInput.checked,dailyFeeCents:Number(feeInput.value),navePixKey:pixInput.value}});say("Configuração registrada.",true);await loadTab();}
    catch(e){say(statusText(e));}
  },"primary"));
  box.append(form,el("h3","Comprovantes pendentes"));
  if(!data.pending?.length)box.append(el("p","Nenhum comprovante pendente.","muted"));
  for(const row of data.pending||[]){
    const item=recordTitle(row.display_name,money(row.amount_cents)+" · "+date(row.submitted_at),"Pendente");
    const link=el("a","Ver comprovante","quiet");link.href=api+"diaria/"+row.id+"/comprovante";link.target="_blank";link.rel="noreferrer";
    item.append(link,control("Confirmar pagamento",async()=>{
      try{await request("diaria/"+row.id+"/decidir",{body:{decision:"confirmed",reviewed:true}});say("Pagamento confirmado.",true);await loadTab();}
      catch(e){say(statusText(e));}
    },"primary"));
    box.append(item);
  }
  return box;
}
(async()=>{
  try{await authenticated(await request("sessao"));}
  catch(e){showLogin();if(e.status!==401&&e.status!==403)say(statusText(e));}
})();
