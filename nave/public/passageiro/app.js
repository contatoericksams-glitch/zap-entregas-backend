"use strict";
(() => {
 const $=id=>document.getElementById(id);
 const notice=$("notice"),hint=$("hint"),quote=$("quote"),result=$("result");
 const data={pickup:null,destination:null};let session=null,sessionPromise=null,quoteRun=0,routeReady=false,currentQuote=null,authenticated=false,cardProof=null,activeQuote=null;
 const msg={entrada:"Digite pelo menos três letras ou um endereço válido.",limite:"Limite de consultas atingido. Tente novamente em alguns instantes.",busca:"A busca está temporariamente indisponível. Tente novamente.",fora_area:"Escolha um endereço em Toledo, Ouro Verde do Oeste ou Novo Sobradinho.",sessao:"Sua sessão terminou. Escolha novamente os dois endereços.",indisponivel:"A consulta de endereços ainda não está disponível. Tente mais tarde.",confirme:"Confirme dois endereços diferentes.",rota:"O valor está indisponível agora. Seus endereços continuam selecionados.",aguarde:"Aguarde um instante e tente novamente.",desatualizado:"As sugestões foram atualizadas. Tente novamente."};
 function friendly(error){return msg[error?.code]||"Não foi possível concluir agora. Confira sua conexão e tente novamente.";}
 async function post(path,body,signal){
  const response=await fetch("/passageiro/api/"+path,{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal});
  let json;try{json=await response.json();}catch{throw Object.assign(Error("rede"),{code:"busca"});}
  if(!response.ok)throw Object.assign(Error("consulta"),{code:json.error,status:response.status});
  return json;
 }
 function updateQuote(){
  quote.disabled=!(data.pickup?.revision&&data.destination?.revision)||!routeReady;
  hint.textContent=!routeReady&&session?"A consulta de valor ainda não está disponível.":data.pickup?.revision&&data.destination?.revision?"Confira os locais e consulte o valor.":"Selecione os dois endereços nas sugestões.";
 }
 function clearResult(){quoteRun++;if(!activeQuote)currentQuote=null;result.hidden=true;$("account-box").hidden=true;updateQuote();}
 function invalidateSession(){
  session=null;routeReady=false;authenticated=false;$("account-send").hidden=false;$("account-email").hidden=false;$("account-code-box").hidden=true;for(const field of Object.values(data)){if(!field)continue;field.revision=null;field.selectedId=null;field.reset=true;field.status.textContent="Escolha o endereço novamente.";field.status.className="field-status";}
  clearResult();
 }
 function getSession(){
  if(session)return Promise.resolve(session);
  if(sessionPromise)return sessionPromise;
  sessionPromise=post("session",{}).then(r=>{session=r.session;routeReady=r.routesConfigured===true;updateQuote();return session;}).finally(()=>{sessionPromise=null;});
  return sessionPromise;
 }
 for(const name of ["pickup","destination"]){
  const input=$(name),list=$(name+"-options"),status=$(name+"-status"),clear=document.querySelector('[data-clear="'+name+'"]');
  const f={name,input,list,status,clear,sequence:0,revision:null,selectedId:null,reset:false,options:[],active:-1,controller:null,timer:null};
  data[name]=f;
  function hide(){list.hidden=true;input.setAttribute("aria-expanded","false");input.removeAttribute("aria-activedescendant");f.active=-1;}
  function show(){if(!f.options.length)return;list.hidden=false;input.setAttribute("aria-expanded","true");}
  function setActive(n){
   if(!f.options.length)return;f.active=(n+f.options.length)%f.options.length;
   for(const [index,node] of [...list.children].entries())node.setAttribute("aria-selected",String(index===f.active));
   const node=list.children[f.active];input.setAttribute("aria-activedescendant",node.id);node.scrollIntoView({block:"nearest"});
  }
  function render(options,seq){
   f.options=options;f.active=-1;list.replaceChildren();input.removeAttribute("aria-activedescendant");
   options.forEach((option,index)=>{
    const item=document.createElement("div");item.id=name+"-option-"+seq+"-"+index;item.className="option";item.setAttribute("role","option");item.setAttribute("aria-selected","false");
    const title=document.createElement("span"),sub=document.createElement("span");title.className="option-title";sub.className="option-subtitle";title.textContent=option.title;sub.textContent=option.subtitle;item.append(title,sub);
    // Keep focus on combobox while touching/clicking a suggestion.
    item.addEventListener("pointerdown",event=>event.preventDefault());item.addEventListener("click",()=>select(option,seq));list.append(item);
   });
   if(options.length&&document.activeElement===input){show();status.textContent=options.length+" sugestões disponíveis.";}
   else{hide();status.textContent=options.length?"": "Não encontramos sugestões. Tente acrescentar o bairro ou a cidade.";}
  }
  async function search(seq){
   const typed=input.value.trim();if(seq!==f.sequence||typed.length<3)return;
   const controller=new AbortController();f.controller=controller;status.className="field-status";status.textContent="Buscando endereços…";
   try{
    const token=await getSession();if(seq!==f.sequence)return;
    const payload={session:token,field:name,input:typed,sequence:seq,reset:f.reset};f.reset=false;
    const r=await post("autocomplete",payload,controller.signal);
    if(seq===f.sequence&&r.sequence===seq&&input.value.trim()===typed)render(Array.isArray(r.suggestions)?r.suggestions:[],seq);
   }catch(error){
    if(error.name==="AbortError"||seq!==f.sequence)return;
    if(error.code==="sessao")invalidateSession();hide();status.textContent=friendly(error);f.reset=true;
   }finally{if(f.controller===controller)f.controller=null;}
  }
  function changed(){
   clearTimeout(f.timer);if(f.controller)f.controller.abort();
   if(f.revision||f.selectedId)f.reset=true;
   f.revision=null;f.selectedId=null;f.sequence++;f.options=[];hide();list.replaceChildren();clear.hidden=input.value.length===0;
   status.className="field-status";status.textContent=input.value.trim().length>0&&input.value.trim().length<3?"Digite pelo menos três letras.":"";clearResult();notice.textContent="";
   if(input.value.trim().length>=3){const seq=f.sequence;f.timer=setTimeout(()=>search(seq),380);}
  }
  async function select(option,seq){
   if(seq!==f.sequence)return;
   clearTimeout(f.timer);f.controller?.abort();hide();f.options=[];status.textContent="Conferindo endereço…";f.reset=true;f.revision=null;clearResult();
   try{
    const token=await getSession();if(seq!==f.sequence)return;
    const r=await post("select",{session:token,field:name,id:option.id,sequence:seq});
    if(seq!==f.sequence)return;
    if(r.requiresNumber){input.value=r.street+" ";clear.hidden=false;status.textContent="Agora informe o número da rua. Escolha o endereço completo na lista.";input.focus();return;}
    if(!r.revision||r.id!==option.id)throw Error("endereco");
    input.value=r.address;f.revision=r.revision;f.selectedId=r.id;clear.hidden=false;status.className="field-status ok";status.textContent="✓ Endereço confirmado"+(r.district?" · "+r.district:"");updateQuote();
    if(name==="pickup"&&!data.destination.revision)data.destination.input.focus();
   }catch(error){
    if(seq!==f.sequence)return;if(error.code==="sessao")invalidateSession();
    status.className="field-status";status.textContent=friendly(error);updateQuote();
   }
  }
  input.addEventListener("input",changed);
  input.addEventListener("focus",()=>{if(f.options.length&&!f.revision)show();});
  input.addEventListener("blur",()=>hide());
  input.addEventListener("keydown",event=>{
   if(event.key==="ArrowDown"&&f.options.length){event.preventDefault();show();setActive(f.active+1);}
   else if(event.key==="ArrowUp"&&f.options.length){event.preventDefault();show();setActive(f.active<0?f.options.length-1:f.active-1);}
   else if(event.key==="Enter"&&f.active>=0&&!list.hidden){event.preventDefault();select(f.options[f.active],f.sequence);}
   else if(event.key==="Escape"){hide();}
  });
  clear.addEventListener("click",()=>{input.value="";changed();input.focus();});
 }
 quote.addEventListener("click",async()=>{
  const pickup=data.pickup.revision,destination=data.destination.revision;
  if(!pickup||!destination||quote.disabled)return;
  if(data.pickup.selectedId===data.destination.selectedId){notice.textContent=msg.confirme;return;}
  const run=++quoteRun;quote.disabled=true;notice.textContent="Consultando o valor da viagem…";
  try{
   const r=await post("quote",{session:await getSession(),pickup,destination});
   if(run!==quoteRun)return;
   if(!Number.isSafeInteger(r.fareCents)||!Number.isFinite(r.distanceMeters)||!Number.isFinite(r.durationSeconds))throw Error("rota");
   $("price").textContent=new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"}).format(r.fareCents/100);
   $("metrics").textContent=new Intl.NumberFormat("pt-BR",{maximumFractionDigits:1}).format(r.distanceMeters/1000)+" km · aproximadamente "+Math.max(1,Math.round(r.durationSeconds/60))+" min";
   currentQuote=r.quoteId??null;
   $("account-box").hidden=!(r.accountConfigured&&currentQuote);
   $("account-status").textContent="";
   if(authenticated&&currentQuote&&!$("account-box").hidden)void bindCurrent();
   result.hidden=false;notice.textContent="";result.scrollIntoView({behavior:"smooth",block:"nearest"});
  }catch(error){if(run!==quoteRun)return;if(error.code==="sessao")invalidateSession();notice.textContent=friendly(error);}
  finally{if(run===quoteRun)updateQuote();}
 });
 async function bindCurrent(){
  const id=currentQuote;if(!id)return;
  try{const r=await post("account/bind",{session:await getSession(),quoteId:id});
   if(currentQuote!==id)return;
   $("account-status").textContent="E-mail confirmado. Consulta vinculada à sua conta, válida até "+new Date(r.expiresAt).toLocaleTimeString("pt-BR",{hour:"2-digit",minute:"2-digit"})+". Nenhuma corrida ou cobrança foi criada.";
   $("ride-actions").hidden=!r.rideRequestAvailable;
   $("account-send").hidden=true;$("account-email").hidden=true;$("account-code-box").hidden=true;
  }catch{$("account-status").textContent="Esta consulta venceu ou não está disponível. Consulte o valor novamente.";}
 }
 $("account-send").addEventListener("click",async()=>{
  const el=$("account-send");el.disabled=true;
  try{await post("account/send",{session:await getSession(),email:$("account-email").value.trim()});$("account-code-box").hidden=false;$("account-status").textContent="Se o e-mail estiver disponível, você receberá o código."; $("account-code").focus();}
  catch{$("account-status").textContent="O envio não está disponível agora. Confira o e-mail e aguarde antes de repetir.";}
  finally{el.disabled=false;}
 });
 $("account-verify").addEventListener("click",async()=>{
  const el=$("account-verify");el.disabled=true;
  try{await post("account/verify",{session:await getSession(),code:$("account-code").value.trim()});authenticated=true;$("account-code").value="";await bindCurrent();}
  catch{$("account-status").textContent="Código inválido ou expirado. Confira o código.";}
  finally{el.disabled=false;}
 });
 function hideCard(){
  cardProof=null;$("driver-identification").hidden=true;$("driver-photo").removeAttribute("src");$("driver-identity").textContent="";$("driver-ack").disabled=true;$("ride-checkout").hidden=true;$("checkout-link").replaceChildren();
 }
 async function requestRide(method){
  if(!currentQuote||activeQuote)return;
  $("ride-pix").disabled=true;$("ride-card-pay").disabled=true;
  try{
   const r=await post("account/request",{session:await getSession(),quoteId:currentQuote,method});
   $("ride-state").textContent=r.status==="no_driver"?"Nenhum motorista disponível. Nenhuma cobrança foi criada.":r.status==="sent"||r.status==="already"?"Procurando motorista disponível…":"Não foi possível solicitar esta corrida agora.";
   $("ride-live").hidden=false;
   if(["sent","already"].includes(r.status)){activeQuote=currentQuote;$("ride-actions").hidden=true;$("pickup").disabled=true;$("destination").disabled=true;for(const b of document.querySelectorAll("[data-clear]"))b.disabled=true;await refreshRide();}
  }catch{$("account-status").textContent="A solicitação ainda não está disponível. Nenhuma cobrança foi criada.";}
  finally{$("ride-pix").disabled=false;$("ride-card-pay").disabled=false;}
 }
 async function refreshRide(){
  if(!activeQuote)return;
  try{
   const result=await post("account/status",{session:await getSession(),quoteId:activeQuote});
   const labels={dispatching:"Procurando motorista…",accepted:result.paymentConfirmed?"Pagamento confirmado. Aguarde sua Nave.":"Motorista aceitou. Confira os dados antes de pagar.",arriving:"A sua Nave chegou.",in_progress:"Viagem em andamento.",completed:"Viagem concluída.",expired:"O prazo terminou.",cancelled:"Corrida cancelada."};
   $("ride-state").textContent=labels[result.status]||"Acompanhe a corrida.";
   if(["expired","cancelled","completed"].includes(result.status)){hideCard();activeQuote=null;$("pickup").disabled=false;$("destination").disabled=false;for(const b of document.querySelectorAll("[data-clear]"))b.disabled=false;return;}
   if(result.status==="accepted"&&!result.paymentConfirmed){
     if(result.checkoutAvailable){$("ride-checkout").hidden=false;}
     else if(!cardProof){
      const card=await post("account/card",{session:await getSession(),quoteId:activeQuote});
      if(!/^data:image\/jpeg;base64,[-+/=A-Za-z0-9]+$/.test(card.photo||""))throw Error("photo");
      cardProof=card.proof;$("driver-identity").textContent=card.name+" · "+card.vehicle+" · "+card.plate;
      $("driver-ack").disabled=true;$("driver-identification").hidden=false;
      $("driver-photo").onload=()=>{$("driver-ack").disabled=false;};$("driver-photo").onerror=()=>{hideCard();};
      $("driver-photo").src=card.photo;
     }
   }else if(result.paymentConfirmed){$("ride-checkout").hidden=true;$("checkout-link").replaceChildren();}
  }catch{$("ride-state").textContent="Ainda não foi possível consultar a corrida. Atualize novamente.";}
 }
 $("ride-pix").addEventListener("click",()=>requestRide("PIX"));$("ride-card-pay").addEventListener("click",()=>requestRide("CARD"));
 $("ride-refresh").addEventListener("click",refreshRide);
 $("driver-ack").addEventListener("click",async()=>{
  if(!activeQuote||!cardProof)return;
  try{await post("account/ack",{session:await getSession(),quoteId:activeQuote,proof:cardProof});$("driver-ack").disabled=true;$("ride-checkout").hidden=false;}
  catch{hideCard();$("ride-state").textContent="Atualize a identificação antes de continuar.";}
 });
 $("ride-checkout").addEventListener("click",async()=>{
  if(!activeQuote)return;let el=$("ride-checkout");el.disabled=true;
  try{
   const r=await post("account/checkout",{session:await getSession(),quoteId:activeQuote});
   const url=new URL(r.checkoutUrl);if(url.protocol!=="https:"||url.hostname!=="www.mercadopago.com.br"||url.pathname!=="/checkout/v1/redirect")throw Error("url");
   const link=document.createElement("a");link.href=url.href;link.target="_blank";link.rel="noopener noreferrer";link.textContent="Abrir Mercado Pago para pagar";$("checkout-link").replaceChildren(link);
  }catch{$("ride-state").textContent="Pagamento indisponível. Não faça Pix por fora do app. Atualize a corrida.";}
  finally{el.disabled=false;}
 });
 let installPrompt=null;
 const install=$("install"),guide=$("install-guide");
 const standalone=matchMedia("(display-mode: standalone)").matches||navigator.standalone===true;
 if(standalone)install.hidden=true;
 window.addEventListener("beforeinstallprompt",event=>{event.preventDefault();installPrompt=event;install.hidden=false;});
 window.addEventListener("appinstalled",()=>{install.hidden=true;guide.hidden=true;installPrompt=null;});
 install.addEventListener("click",async()=>{
  if(installPrompt){try{await installPrompt.prompt();await installPrompt.userChoice;}catch{}installPrompt=null;return;}
  const ios=/iPhone|iPad|iPod/i.test(navigator.userAgent)||(navigator.platform==="MacIntel"&&navigator.maxTouchPoints>1);
  $("install-instructions").textContent=ios?"No Safari, toque em Compartilhar e depois em Adicionar à Tela de Início.":"Abra o menu do Chrome ou Edge e escolha Instalar aplicativo ou Adicionar à tela inicial.";
  guide.hidden=false;guide.scrollIntoView({behavior:"smooth",block:"nearest"});
 });
 $("close-guide").addEventListener("click",()=>{guide.hidden=true;install.focus();});
 if("serviceWorker" in navigator&&window.isSecureContext)navigator.serviceWorker.register("/passageiro/sw.js",{scope:"/passageiro/"}).catch(()=>{});
 window.addEventListener("offline",()=>{notice.textContent="Você está sem conexão. A busca de endereço precisa de internet.";});
 // Session creation only after typed search, not page load.
 updateQuote();
})();
