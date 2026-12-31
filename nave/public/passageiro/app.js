"use strict";
(() => {
 const $=id=>document.getElementById(id);
 const notice=$("notice"),hint=$("hint"),quote=$("quote"),result=$("result");
 const data={pickup:null,destination:null};let session=null,sessionPromise=null,quoteRun=0,routeReady=false,currentQuote=null,authenticated=false,signedEmail="",cardProof=null,cardShown=false,activeQuote=null,lastCompletedQuote=null,rideRefreshing=false;
 const sessionKey="nave-passenger-session";
 function rememberSession(){try{if(session)sessionStorage.setItem(sessionKey,JSON.stringify({session,email:authenticated?signedEmail:"",routes:routeReady}));}catch{}}
 function forgetSession(){try{sessionStorage.removeItem(sessionKey);}catch{}}
 function showSignedIn(){
  authenticated=true;
  $("account-identify").hidden=true;
  $("account-signed").hidden=false;
  $("account-signed-email").textContent=signedEmail||"Conta confirmada";
  $("account-box").hidden=false;
  rememberSession();
 }
 function showSignedOut(){
  authenticated=false;signedEmail="";
  $("account-identify").hidden=false;
  $("account-signed").hidden=true;
  $("account-signed-email").textContent="";
  $("account-send").hidden=false;$("account-email").hidden=false;$("account-code-box").hidden=true;
  forgetSession();
 }
 const msg={entrada:"Digite pelo menos três letras ou um endereço válido.",limite:"Limite temporário de consultas atingido. Tente novamente em alguns instantes.",limite_campo:"Este campo atingiu o limite de consultas. Inicie uma nova consulta se precisar.",limite_sessao:"Esta sessão atingiu o limite de consultas. Reabra o aplicativo para iniciar outra.",busca:"A busca está temporariamente indisponível. Tente novamente.",fora_area:"Escolha um endereço em Toledo, Ouro Verde do Oeste ou Novo Sobradinho.",sessao:"Sua sessão terminou. Escolha novamente os dois endereços.",indisponivel:"A consulta de endereços ainda não está disponível. Tente mais tarde.",confirme:"Confirme dois endereços diferentes.",rota:"O valor está indisponível agora. Seus endereços continuam selecionados.",aguarde:"Aguarde um instante e tente novamente.",desatualizado:"As sugestões foram atualizadas. Tente novamente."};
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
 function clearProfile(){const form=$("passenger-profile");form.reset();form.hidden=true;$("profile-status").textContent="";$("profile-selfie-preview").hidden=true;$("profile-selfie-preview").removeAttribute("src");$("profile-selfie-status").textContent="Nenhuma foto escolhida.";}
 function maskCpf(value){const digits=String(value||"").replace(/\D/g,"").slice(0,11);return digits.replace(/(\d{3})(\d)/,"$1.$2").replace(/(\d{3})(\d)/,"$1.$2").replace(/(\d{3})(\d{1,2})$/,"$1-$2");}
 function clearResult(){clearProfile();quoteRun++;if(!activeQuote)currentQuote=null;result.hidden=true;if(!activeQuote)$("account-box").hidden=true;updateQuote();}
 function invalidateSession(){
  session=null;routeReady=false;hideCard();$("receipt-text").textContent="";$("receipt-text").hidden=true;$("receipt-download").hidden=true;showSignedOut();$("account-box").hidden=false;for(const field of Object.values(data)){if(!field)continue;field.revision=null;field.selectedId=null;field.reset=true;field.status.textContent="Escolha o endereço novamente.";field.status.className="field-status";}
  clearResult();
 }
 function getSession(){
  if(session)return Promise.resolve(session);
  if(sessionPromise)return sessionPromise;
  sessionPromise=post("session",{}).then(r=>{session=r.session;routeReady=r.routesConfigured===true;rememberSession();updateQuote();return session;}).finally(()=>{sessionPromise=null;});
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
   if(input.value.trim().length>=3){const seq=f.sequence;f.timer=setTimeout(()=>search(seq),600);}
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
   showSignedIn();
   $("account-status").textContent="";
   $("ride-actions").hidden=!r.rideRequestAvailable;
   $("passenger-profile").hidden=!r.profileRequired||!r.profileAvailable;
   if(r.profileRequired&&!r.profileAvailable)$("account-status").textContent="O cadastro de segurança será disponibilizado assim que a NAVE concluir sua preparação. Nenhuma corrida ou cobrança foi criada.";
   else if(r.profileRequired)$("account-status").textContent="Complete seu cadastro para solicitar sua primeira corrida.";
   else if(r.profileComplete&&!r.rideRequestAvailable)$("account-status").textContent="Cadastro concluído. A solicitação de corridas ainda não está disponível. Você já pode consultar valores.";
   else if(r.rideRequestAvailable)$("ride-pay-note").textContent="Escolha Pix ao motorista ou dinheiro. Você paga o motorista direto no fim da viagem. A NAVE não cobra a corrida.";
   if(!$("passenger-profile").hidden)$("passenger-profile").scrollIntoView({behavior:"smooth",block:"nearest"});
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
  try{await post("account/verify",{session:await getSession(),code:$("account-code").value.trim()});signedEmail=$("account-email").value.trim();showSignedIn();$("account-code").value="";await recoverRide();if(currentQuote&&!activeQuote)await bindCurrent();}
  catch{$("account-status").textContent="Código inválido ou expirado. Confira o código.";}
  finally{el.disabled=false;}
 });
 async function selfieData(file){
  if(!file||!["image/jpeg","image/png"].includes(file.type)||file.size>8*1024*1024)throw Error("foto");
  const bitmap=await createImageBitmap(file);
  try{
   if(bitmap.width<160||bitmap.height<160||bitmap.width*bitmap.height>32000000)throw Error("foto");
   const scale=Math.min(1,640/Math.max(bitmap.width,bitmap.height)),canvas=document.createElement("canvas");
   canvas.width=Math.round(bitmap.width*scale);canvas.height=Math.round(bitmap.height*scale);
   if(canvas.width<160||canvas.height<160)throw Error("foto");
   const context=canvas.getContext("2d",{alpha:false});context.fillStyle="#fff";context.fillRect(0,0,canvas.width,canvas.height);context.drawImage(bitmap,0,0,canvas.width,canvas.height);
   for(const quality of [.76,.62,.48,.36]){const value=canvas.toDataURL("image/jpeg",quality);if(value.length<=110000)return value;}
   throw Error("foto");
  }finally{bitmap.close();}
 }
 $("profile-cpf").addEventListener("input",()=>{$("profile-cpf").value=maskCpf($("profile-cpf").value);});
 $("profile-selfie-button").addEventListener("click",()=>$("profile-selfie").click());
 $("profile-selfie").addEventListener("change",()=>{
  const file=$("profile-selfie").files[0], preview=$("profile-selfie-preview"), status=$("profile-selfie-status");
  if(!file){preview.hidden=true;preview.removeAttribute("src");status.textContent="Nenhuma foto escolhida.";return;}
  status.textContent=file.name||"Foto escolhida.";
  const url=URL.createObjectURL(file);preview.src=url;preview.hidden=false;
 });
 $("passenger-profile").addEventListener("submit",async e=>{
  e.preventDefault();if(!authenticated||!currentQuote||activeQuote)return;
  const button=$("profile-save"),id=currentQuote;button.disabled=true;$("profile-status").textContent="Salvando seu cadastro em segurança…";
  try{
   const selfie=await selfieData($("profile-selfie").files[0]);
   if(!authenticated||currentQuote!==id)return;
   await post("account/profile",{session:await getSession(),quoteId:id,name:$("profile-name").value,address:$("profile-address").value,cpf:$("profile-cpf").value,selfie,noticeVersion:"passenger-safety-v1",acknowledged:$("profile-ack").checked});
   clearProfile();if(currentQuote===id)await bindCurrent();
  }catch(e){
   $("profile-status").textContent=e.code==="perfil_dados"?"Confira seu nome completo, CPF e endereço.":e.code==="perfil_expirado"?"Cadastro anterior expirado. Solicite suporte para concluir a atualização.":e.message==="foto"||e.code==="perfil_foto"?"Selecione uma foto clara JPG ou PNG de até 8 MB.":"Não foi possível salvar. Confira a consulta e tente novamente.";
  }finally{button.disabled=false;}
 });
 function hideCard(){
  cardProof=null;cardShown=false;$("driver-identification").hidden=true;$("driver-photo").removeAttribute("src");$("driver-identity").textContent="";$("driver-ack").disabled=true;$("ride-checkout").hidden=true;$("checkout-link").replaceChildren();
  $("ride-track").hidden=true;$("track-details").hidden=true;
 }
 let mapConfig=null;
 function showTrack(track){
  if(!track){$("ride-track").hidden=true;return;}
  $("ride-track").hidden=false;
  $("track-banner").textContent=track.banner||"Acompanhe a corrida";
  $("track-distance").textContent=track.distanceMeters!=null?(track.distanceMeters/1000).toLocaleString("pt-BR",{maximumFractionDigits:1})+" km":"Aguardando a localização do motorista.";
  $("track-progress-bar").style.width=(Number(track.progress)||0)+"%";
  $("track-note").textContent=track.paymentNote||(!track.position?"A posição aparece quando o motorista compartilhar a localização no painel.":"");
  const driver=track.driver;
  $("track-card").hidden=!driver;
  if(driver){
   $("track-photo").src=driver.photo||"";
   $("track-photo").hidden=!driver.photo;
   $("track-rating").textContent=driver.rating?.label||"Novo";
   $("track-plate").textContent=driver.plate||"";
   $("track-who").textContent=[driver.name,driver.vehicle].filter(Boolean).join(" · ");
   $("track-details-photo").src=driver.photo||"";
   $("track-details-rating").textContent=driver.rating?.label||"Novo";
   $("track-details-plate").textContent=driver.plate||"";
   $("track-details-who").textContent=[driver.name,driver.vehicle].filter(Boolean).join(" · ");
  }
  const contact=track.contact||{};
  for(const [id,url] of [["track-message",contact.messageUrl],["track-call",contact.callUrl]]){
   const link=$(id);link.hidden=!url;if(url){link.href=url;link.target="_blank";link.rel="noopener noreferrer";}
  }
  $("track-contact-note").textContent=contact.relay?"Mensagem e ligação passam pelo WhatsApp da NAVE. O número pessoal do motorista não é mostrado.":"O contato com o motorista é feito pela NAVE. O número pessoal não é compartilhado.";
  if(window.NaveTrack)void NaveTrack.render(track,mapConfig);
 }
 function showDirectPay(result){
  const box=$("direct-pay");
  if(!result||result.status!=="completed"){box.hidden=true;return;}
  box.hidden=false;
  const fare=new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"}).format(Number(result.fareCents||0)/100);
  $("direct-pay-fare").textContent="Valor da corrida: "+fare+".";
  if(result.paymentConfirmed){
   $("direct-pay-note").textContent="O motorista confirmou o recebimento. Pagamento direto ao motorista.";
   $("direct-pay-key").hidden=true;$("direct-pay-copy").hidden=true;return;
  }
  if(result.paymentMethod==="CASH"){
   $("direct-pay-note").textContent="Pague o valor em dinheiro ao motorista. Ele confirma o recebimento no painel.";
   $("direct-pay-key").hidden=true;$("direct-pay-copy").hidden=true;return;
  }
  $("direct-pay-note").textContent=result.driverPixKey?"Pague o motorista com Pix, usando a chave abaixo.":"O motorista ainda não cadastrou a chave Pix. Combine o Pix direto com ele.";
  $("direct-pay-key").hidden=!result.driverPixKey;
  $("direct-pay-key").textContent=result.driverPixKey||"";
  $("direct-pay-copy").hidden=!result.driverPixKey;
 }
 async function requestRide(method){
  if(!currentQuote||activeQuote)return;
  $("ride-pix").disabled=true;$("ride-card-pay").disabled=true;
  try{
   const r=await post("account/request",{session:await getSession(),quoteId:currentQuote,method});
   $("ride-state").textContent=r.status==="no_driver"?"Nenhum motorista disponível.":r.status==="sent"||r.status==="already"?"Estamos buscando motoristas na sua região…":"Não foi possível solicitar esta corrida agora.";
   $("ride-live").hidden=false;
   if(["sent","already"].includes(r.status)){activeQuote=currentQuote;$("ride-actions").hidden=true;$("pickup").disabled=true;$("destination").disabled=true;for(const b of document.querySelectorAll("[data-clear]"))b.disabled=true;await refreshRide();}
  }catch(e){if(e.code==="perfil_obrigatorio")await bindCurrent();else $("account-status").textContent="A solicitação ainda não está disponível.";}
  finally{$("ride-pix").disabled=false;$("ride-card-pay").disabled=false;}
 }
 async function refreshRide(){
  if(!activeQuote||rideRefreshing||!authenticated)return;rideRefreshing=true;
  try{
   const result=await post("account/status",{session:await getSession(),quoteId:activeQuote});
   const labels={dispatching:"Estamos buscando motoristas na sua região…",accepted:"Motorista aceitou. Confira os dados antes do embarque.",arriving:"A sua Nave chegou.",in_progress:"Viagem em andamento.",completed:result.paymentConfirmed?"Viagem concluída. Pagamento confirmado pelo motorista.":"Viagem concluída. Pague o motorista direto.",expired:"O prazo terminou.",cancelled:"Corrida cancelada."};
   $("ride-state").textContent=labels[result.status]||"Acompanhe a corrida.";
   $("ride-cancel").hidden=!["dispatching","accepted"].includes(result.status);
   showDirectPay(result);
   if(result.status==="completed"){lastCompletedQuote=activeQuote;$("ride-receipt").hidden=false;}
   if(["expired","cancelled"].includes(result.status)||(result.status==="completed"&&result.paymentConfirmed)){hideCard();activeQuote=null;$("pickup").disabled=false;$("destination").disabled=false;for(const b of document.querySelectorAll("[data-clear]"))b.disabled=false;if(result.status!=="completed")showDirectPay(null);return;}
   if(result.status==="completed"){hideCard();return;}
   showTrack(result.track||null);
   if(result.status==="accepted"){
     if(!cardShown){
      const card=await post("account/card",{session:await getSession(),quoteId:activeQuote});
      if(!/^data:image\/jpeg;base64,[-+/=A-Za-z0-9]+$/.test(card.photo||""))throw Error("photo");
      cardProof=card.proof??null;cardShown=true;$("driver-identity").textContent=card.name+" · "+card.vehicle+" · "+card.plate;
      $("driver-ack").disabled=true;$("driver-identification").hidden=false;
      $("driver-photo").onload=()=>{$("driver-ack").disabled=card.acknowledged===true;};$("driver-photo").onerror=()=>{hideCard();};
      $("driver-photo").src=card.photo;
     }
   }
  }catch(error){if(error.code==="sessao")invalidateSession();$("ride-state").textContent="Ainda não foi possível consultar a corrida. Se necessário, confirme seu e-mail novamente.";}finally{rideRefreshing=false;}
 }
 $("ride-pix").addEventListener("click",()=>requestRide("PIX_DRIVER"));$("ride-card-pay").addEventListener("click",()=>requestRide("CASH"));
 $("direct-pay-copy").addEventListener("click",async()=>{
  const key=$("direct-pay-key").textContent;if(!key)return;
  try{await navigator.clipboard.writeText(key);$("direct-pay-note").textContent="Chave Pix copiada.";}
  catch{$("direct-pay-note").textContent="Copie a chave Pix mostrada acima.";}
 });
 $("ride-refresh").addEventListener("click",refreshRide);
 setInterval(()=>{if(activeQuote&&authenticated&&!document.hidden)void refreshRide();},4000);
 $("track-card").addEventListener("click",()=>{$("track-details").hidden=false;});
 $("track-details-close").addEventListener("click",()=>{$("track-details").hidden=true;});
 $("driver-ack").addEventListener("click",async()=>{
  if(!activeQuote||!cardProof)return;
  try{await post("account/ack",{session:await getSession(),quoteId:activeQuote,proof:cardProof});$("driver-ack").disabled=true;await refreshRide();}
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
 async function recoverRide(){
  const r=await post("account/recover",{session:await getSession()});
  showSignedIn();
  $("account-status").textContent="";
  if(!r.found)return;
  $("ride-live").hidden=false;
  if(r.status==="completed"){lastCompletedQuote=r.quoteId;activeQuote=r.quoteId;$("ride-receipt").hidden=false;$("ride-state").textContent="Sua última viagem foi concluída.";await refreshRide();return;}
  activeQuote=r.quoteId;currentQuote=null;$("ride-actions").hidden=true;
  $("pickup").disabled=true;$("destination").disabled=true;for(const b of document.querySelectorAll("[data-clear]"))b.disabled=true;
  await refreshRide();
 }
 $("open-account").addEventListener("click",async()=>{
  $("account-box").hidden=false;
  try{await getSession();if(authenticated)await recoverRide();else{$("account-identify").hidden=false;$("account-email").focus();}}
  catch{$("account-status").textContent="A conta ainda não está disponível.";}
 });
 $("account-logout").addEventListener("click",async()=>{
  try{if(session)await post("account/logout",{session});}catch{}
  activeQuote=null;lastCompletedQuote=null;currentQuote=null;invalidateSession();$("account-box").hidden=true;$("ride-live").hidden=true;$("ride-actions").hidden=true;$("passenger-profile").hidden=true;
  $("account-email").value="";$("account-code").value="";$("account-status").textContent="";$("ride-state").textContent="";
  $("pickup").disabled=false;$("destination").disabled=false;for(const b of document.querySelectorAll("[data-clear]"))b.disabled=false;
 });
 $("ride-cancel").addEventListener("click",async()=>{
  if(!activeQuote||!window.confirm("Cancelar esta corrida?"))return;
  try{
   const r=await post("account/cancel",{session:await getSession(),quoteId:activeQuote});
   if(["payment_review","paid_or_started"].includes(r.status)){$("ride-state").textContent="Não é possível cancelar automaticamente: o pagamento ou a viagem precisa ser conferido pela Central. Não faça outro pagamento.";return;}
   await refreshRide();
  }catch{$("ride-state").textContent="Cancelamento não confirmado. Atualize a corrida.";}
 });
 $("ride-receipt").addEventListener("click",async()=>{
  if(!lastCompletedQuote)return;
  try{
   const response=await post("account/receipt",{session:await getSession(),quoteId:lastCompletedQuote});
   const r=response.receipt,p=r?.payload;
   if(response.status!=="issued"||!p){$("ride-state").textContent=response.status==="pending_payment"?"Recibo aguardando o motorista confirmar o recebimento.":response.status==="pending_gps"?"Recibo aguardando conferência do registro GPS.":"Recibo ainda não disponível. Aguarde a Central.";return;}
   const formatDate=x=>new Date(x).toLocaleString("pt-BR");
   const loc=id=>"https://www.google.com/maps/search/?api=1&query=local&query_place_id="+encodeURIComponent(id);
   $("receipt-text").textContent=["NAVE MOBILIDADE | RECIBO DE CORRIDA",r.receipt_id,"Emitido: "+formatDate(r.issued_at),"Embarque (local selecionado): "+loc(p.pickup_place_id),"Destino (local selecionado): "+loc(p.destination_place_id),"Motorista: "+p.driver,"Veículo: "+p.vehicle+" · "+p.plate,"Início: "+formatDate(p.started_at),"Fim: "+formatDate(p.ended_at),"Distância registrada por GPS: "+(p.observed_distance_m/1000).toLocaleString("pt-BR",{maximumFractionDigits:2})+" km","Duração registrada: "+Math.round(p.duration_seconds/60)+" min","Total: "+new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"}).format(p.total_cents/100),"Pagamento: "+(p.payment_note||"pago direto ao motorista")+" · "+(p.payment_method==="CASH"?"dinheiro":"Pix ao motorista")+" · confirmado em "+formatDate(p.paid_at)].join("\n");
   $("receipt-text").hidden=false;$("receipt-download").hidden=false;
  }catch{$("ride-state").textContent="Recibo temporariamente indisponível.";}
 });
 $("receipt-download").addEventListener("click",()=>{
  const data=$("receipt-text").textContent;if(!data)return;
  const url=URL.createObjectURL(new Blob([data],{type:"text/plain;charset=utf-8"}));
  const a=document.createElement("a");a.href=url;a.download="recibo-nave.txt";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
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
 fetch("/passageiro/api/config",{cache:"no-store",credentials:"same-origin"}).then(r=>r.ok?r.json():{}).then(r=>{mapConfig=r;$("open-account").hidden!==undefined&&($("open-account").hidden=r.accountConfigured!==true);const notice=$("launch-notice");if(notice){if(r.launchNoticeVisible===false)notice.hidden=true;else if(r.launchLabel)notice.textContent="Lançamento em "+r.launchLabel+". Crie sua conta agora e esteja pronto para pedir sua Nave.";}}).catch(()=>{});
 try{
  const saved=JSON.parse(sessionStorage.getItem(sessionKey)||"null");
  if(saved&&typeof saved.session==="string"){
   session=saved.session;signedEmail=typeof saved.email==="string"?saved.email:"";routeReady=saved.routes===true;updateQuote();
   post("account/recover",{session}).then(async()=>{showSignedIn();await recoverRide();}).catch(()=>{session=null;routeReady=false;showSignedOut();$("account-box").hidden=true;updateQuote();});
  }
 }catch{}
 // Session creation only after typed search or explicit account opening, not page load.
 updateQuote();
})();
