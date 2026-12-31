"use strict";
const $ = (id) => document.getElementById(id);
const money = new Intl.NumberFormat("pt-BR", {style:"currency",currency:"BRL"});
let token = "", model = null, loading = false, accepting = false, online = false, presenceBusy = false;
let gpsRide = "", gpsWatch = null, gpsLast = 0, gpsBusy = false, gpsPausedRide = "";
let gpsSavedAt = 0, gpsSamples = 0, gpsStaleTimer = null, gpsStarted = 0;
function renderGpsFreshness() {
  if (!gpsRide) return;
  const since = Date.now()-(gpsSavedAt||gpsStarted);
  if (since>45000) $("trip-gps-status").textContent = "Sem novo GPS há "+Math.floor(since/1000)+" s; o trajeto pode ter lacunas. Mantenha o painel aberto, sem interagir enquanto dirige.";
  else if (document.hidden) $("trip-gps-status").textContent = "Painel em segundo plano. A coleta pode ser suspensa pelo celular.";
  else if(gpsSavedAt) $("trip-gps-status").textContent = gpsSamples+" amostra(s) nesta sessão. Última recebida há "+Math.floor(since/1000)+" s. Mantenha o painel aberto.";
}
document.addEventListener("visibilitychange",renderGpsFreshness);
function stopTripGps(note = "") {
  if (gpsWatch !== null) navigator.geolocation.clearWatch(gpsWatch);
  gpsWatch = null; gpsRide = "";
  if (gpsStaleTimer !== null) clearInterval(gpsStaleTimer);
  gpsStaleTimer = null;
  $("trip-gps-button").textContent = "Compartilhar trajeto";
  $("trip-gps-status").textContent = note;
}
function startTripGps() {
  const id = model?.ride?.id;
  if (gpsWatch !== null || !token || !id || !["accepted","arriving","in_progress"].includes(model?.ride?.status)) return;
  if (!window.isSecureContext || !navigator.geolocation) {
    stopTripGps("Localização indisponível neste navegador."); return;
  }
  gpsRide = id; gpsLast = 0; gpsSavedAt = 0; gpsSamples = 0; gpsStarted=Date.now();
  gpsStaleTimer=setInterval(renderGpsFreshness,5000);
  $("trip-gps-status").textContent = "Aguardando localização. Mantenha o painel aberto.";
  $("trip-gps-button").textContent = "Parar compartilhamento";
  gpsWatch = navigator.geolocation.watchPosition(async (pos) => {
    // A browser may still supply an occasional fresh fix while not visible.
    // It may also suspend this watcher; no background guarantee is implied.
    if (id !== gpsRide || !token || !["accepted","arriving","in_progress"].includes(model?.ride?.status) || gpsBusy || Date.now() - gpsLast < 5000) return;
    if (!Number.isFinite(pos.timestamp) || Math.abs(Date.now()-pos.timestamp) > 15000 || !Number.isFinite(pos.coords.accuracy) || pos.coords.accuracy > 80) {
      $("trip-gps-status").textContent="Aguardando um sinal de GPS mais preciso."; return;
    }
    gpsLast = Date.now(); gpsBusy = true;
    try {
      const got = await request("corridas/"+encodeURIComponent(id)+"/posicao",{
        latitude:pos.coords.latitude,longitude:pos.coords.longitude,accuracy:pos.coords.accuracy,
      });
      if (id===gpsRide && got.saved) { gpsSavedAt=Date.now();gpsSamples++;renderGpsFreshness(); }
    } catch(e) {
      if (id===gpsRide) {
        if ([401,403,404].includes(e.status)) stopTripGps("Compartilhamento interrompido.");
        else $("trip-gps-status").textContent="Sem conexão para enviar o GPS.";
      }
    } finally {gpsBusy=false;}
  }, (e) => {
    if(e?.code===1)stopTripGps("Autorize a localização para registrar o trajeto.");
    else if (id===gpsRide) $("trip-gps-status").textContent="GPS indisponível no momento. Aguardando nova amostra.";
  },{
    enableHighAccuracy:true,maximumAge:0,timeout:15000,
  });
}
$("trip-gps-button").addEventListener("click", () => {
  if (gpsWatch===null) { gpsPausedRide = ""; startTripGps(); }
  else { gpsPausedRide = gpsRide; stopTripGps("Compartilhamento pausado."); }
});


const message = (s) => { $("message").textContent = s; };
const price = (n) => n == null ? "Valor indisponível" : money.format(Number(n)/100);
function logout() {
  stopTripGps();
  token = ""; model = null; online = false;
  $("documents").hidden = true; $("docs-list").replaceChildren(); $("docs-extra-list").replaceChildren(); $("docs-state").textContent=""; $("docs-basic-progress").textContent=""; $("docs-extra-progress").textContent=""; $("docs-basic-received").hidden=true; $("docs-before-rides").open=false;
  $("panel").hidden = true; $("login").hidden = pinMode;
  $("pin-login").hidden = !pinMode;
  ["driver","pickup","destination","fare","ride-status","empty","fee-today","fee-hours","fee-progress"].forEach(id => $(id).textContent = "");
  $("fee-card").hidden = true;
  $("offers").replaceChildren(); $("vehicles").replaceChildren(); $("active").hidden = true;
}
async function request(path, body) {
  const headers = {Accept:"application/json"};
  if (token) headers.Authorization = "Bearer " + token;
  if (body) headers["Content-Type"] = "application/json";
  const r = await fetch("/api/motorista/" + path, {
    method:body ? "POST":"GET",headers,body:body ? JSON.stringify(body):undefined,
    cache:"no-store",signal:AbortSignal.timeout(12000),
  });
  if (!r.ok) throw Object.assign(new Error(),{status:r.status});
  return r.json();
}
function failure(e, login = false) {
  if (e.status === 401 || e.status === 403) logout();
  message(({400:"Confira os dados e tente de novo.",401:login ? "E-mail ou senha não conferem.":"Entre novamente para continuar.",
    403:"Seu cadastro ainda não está liberado pela central.",404:"Painel indisponível no momento.",
    409:"Essa ação não está mais disponível. Confira a corrida no painel.",429:"Muitas tentativas. Aguarde um pouco."})[e.status] ||
    "Não deu para confirmar a operação. Atualize o painel antes de tentar de novo.");
}
function hoursLabel(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(total / 3600), minutes = Math.floor((total % 3600) / 60);
  return hours + " h " + String(minutes).padStart(2, "0") + " min";
}
function renderFee(fee) {
  const card = $("fee-card");
  if (!fee) { card.hidden = true; return; }
  card.hidden = false;
  const threshold = Number(fee.hourThreshold) || 6;
  const slots = Number(fee.slotCount) || 20;
  const daily = ((Number(fee.dailyFeeCents) || 2000) / 100).toLocaleString("pt-BR",{style:"currency",currency:"BRL"});
  if (fee.assignedToday) $("fee-today").textContent = "Hoje: taxa zero.";
  else if (fee.billingEnabled && fee.dailyPaidToday) $("fee-today").textContent = "Hoje: diária paga.";
  else if (fee.billingEnabled) $("fee-today").textContent = "Hoje: diária " + daily + ".";
  else $("fee-today").textContent = "Hoje: taxa zero. A cobrança da diária está desligada.";
  $("fee-hours").textContent = "Tempo online hoje: " + hoursLabel(fee.onlineSecondsToday) + ".";
  const missing = Math.max(0, threshold * 3600 - (Number(fee.onlineSecondsToday) || 0));
  $("fee-progress").textContent = fee.thresholdReachedToday
    ? "Você já completou " + threshold + " h hoje e concorre às " + slots + " vagas de taxa zero de amanhã. Se mais de " + slots + " motoristas completarem, a vaga não é garantida."
    : "Faltam " + hoursLabel(missing) + " para " + threshold + " h. Ao completar, você concorre às " + slots + " vagas de taxa zero de amanhã. Se mais de " + slots + " motoristas completarem, a vaga não é garantida.";
  const needPay = fee.billingEnabled && !fee.assignedToday && !fee.dailyPaidToday;
  $("fee-pay").hidden = !needPay;
  $("fee-pay").textContent = needPay
    ? (fee.dailyPendingToday ? "Comprovante enviado. Aguarde a Central confirmar a diária de " + daily + "." : "Pague a diária de " + daily + " para receber corridas hoje.")
    : "";
  $("fee-pix").hidden = !needPay || !fee.navePixKey;
  $("fee-pix").textContent = fee.navePixKey ? "Pix da NAVE: " + fee.navePixKey : "";
  $("fee-receipt-label").hidden = !needPay || fee.dailyPendingToday;
  $("fee-receipt-send").hidden = !needPay || fee.dailyPendingToday;
}
function render() {
  if (!model) return;
  $("login").hidden = true; $("pin-login").hidden = true; $("panel").hidden = false;
  $("driver").textContent = model.driverCode || "Motorista";
  const note=$("exception-note");
  if(note){
    note.hidden=!model.exceptionUntil;
    note.textContent=model.exceptionUntil?"Envie os documentos pendentes até "+new Date(model.exceptionUntil).toLocaleDateString("pt-BR",{timeZone:"America/Sao_Paulo"})+".":"";
  }
  renderFee(model.fee);
  if ($("pix-key") && document.activeElement !== $("pix-key")) $("pix-key").value = model.pixKey || model.fee?.pixKey || "";
  const current = $("vehicles").value;
  $("vehicles").replaceChildren(...model.vehicles.map(v => {
    const opt = document.createElement("option"); opt.value = v.id;
    opt.textContent = [v.make,v.model,v.plate].filter(Boolean).join(" · "); return opt;
  }));
  if (model.vehicles.some(v => v.id === current)) $("vehicles").value = current;
  $("active").hidden = !model.ride;
  const ride = model.ride;
  const canShare = Boolean(ride && ["accepted","arriving","in_progress"].includes(ride.status));
  $("trip-gps").hidden = !canShare;
  if (gpsRide && (!canShare || gpsRide!==ride.id)) stopTripGps();
  if (canShare && gpsWatch===null && gpsPausedRide!==ride.id) startTripGps();
  $("ride-status").textContent = ride ? ({accepted:"Corrida aceita. Vá ao embarque.",arriving:"Chegada registrada. Confirme o local com o passageiro.",in_progress:"Viagem iniciada.",completed:ride.requested_payment_method==="CASH"?"Viagem concluída. Receba o valor em dinheiro e confirme.":"Viagem concluída. Receba o Pix e confirme o pagamento."})[ride.status] || "" : "";
  $("pickup").textContent = ride?.pickup_label ?? "";
  $("destination").textContent = ride?.destination_label ?? "";
  $("fare").textContent = ride ? price(ride.fare_quote_cents) : "";
  const availability = document.createElement("button");
  availability.type="button";
  availability.textContent=online?"Ficar indisponível":"Ficar disponível";
  availability.disabled=presenceBusy || (!online && !model.vehicles.length);
  availability.addEventListener("click",()=>setPresence(!online));
  if(model.dispatchEnabled) $("availability").replaceChildren(availability);
  else $("availability").textContent="O despacho ainda está desativado.";
  $("web-photo-consent").hidden=!model.webConsentEnabled;
  $("web-photo-consent-button").textContent=model.photoConsent?"Revogar identificação no app":"Autorizar identificação no app";
  $("ride-action").replaceChildren();
  if(ride && ride.status!=="completed"){
    for(const [label,url] of [["Abrir embarque no Google Maps",ride.pickupNavigation],["Abrir destino no Google Maps",ride.destinationNavigation]]){
      if(typeof url!=="string"||!url.startsWith("https://www.google.com/maps/dir/?"))continue;
      const link=document.createElement("a");link.textContent=label;link.href=url;link.target="_blank";link.rel="noopener noreferrer";$("ride-action").append(link,document.createElement("br"));
    }
  }
  if (ride) {
    const next = ({accepted:"arriving",arriving:"in_progress",in_progress:"completed"})[ride.status];
    if(next) {
      const action = document.createElement("button");
      action.type="button";
      action.textContent=({arriving:"Cheguei ao embarque",in_progress:model.tripGpsEnabled?"Confirmar local e iniciar com GPS":"Confirmar local e iniciar",completed:"Encerrar corrida"})[next];
      action.disabled=accepting;
      action.addEventListener("click",()=>advance(ride.id,next));
      $("ride-action").append(action);
    } else if (ride.status==="completed" && !ride.directPaymentConfirmed) {
      const paid = document.createElement("button");
      paid.type="button"; paid.textContent="Recebi o pagamento"; paid.disabled=accepting;
      paid.addEventListener("click",()=>confirmPayment(ride.id));
      $("ride-action").append(paid);
    }
  }
  $("empty").textContent = ride ? "Conclua a corrida atual antes de aceitar outra." : !model.vehicles.length
    ? "Nenhum veículo aprovado. Fale com a central." : !model.offers.length ? "Nenhuma oferta no momento." : "";
  $("offers").replaceChildren(...(ride ? [] : model.offers.map(offer => {
    const row = document.createElement("li"), heading = document.createElement("strong"), info = document.createElement("div");
    heading.textContent = "Primeira Classe · " + price(offer.ride?.fare_quote_cents);
    info.textContent = [offer.ride?.route_distance_m == null ? "" : (offer.ride.route_distance_m / 1000).toLocaleString("pt-BR",{maximumFractionDigits:1}) + " km",
      offer.ride?.route_duration_s == null ? "" : Math.ceil(offer.ride.route_duration_s / 60) + " min"].filter(Boolean).join(" · ");
    const accept = document.createElement("button"); accept.type = "button"; accept.textContent = "Aceitar corrida";
    accept.disabled = accepting || !model.vehicles.length;
    accept.addEventListener("click", () => take(offer.id)); row.append(heading,info,accept); return row;
  })));
}
async function refresh() {
  if (!token || loading || accepting || document.hidden || !$("documents").hidden) return;
  loading = true; $("refresh").disabled = true;
  const before = token;
  try {
    if (online && !presenceBusy) {
      await request("disponibilidade",{available:true,vehicleId:$("vehicles").value});
      pingPosition();
    }
    const result = await request("painel");
    if (before === token) {model = result; render();}
  } catch (e) { if (before === token) failure(e); }
  finally {loading = false; $("refresh").disabled = false;}
}
async function setPresence(next) {
  if (!token || presenceBusy || loading) return;
  presenceBusy = true; render();
  const before = token;
  try {
    await request("disponibilidade",{available:next,vehicleId:$("vehicles").value});
    if (token === before) { online=next; message(next?"Você está disponível enquanto o painel estiver aberto.":"Você ficou indisponível."); }
  } catch (e) {if(token===before){online=false;failure(e);}}
  finally {presenceBusy=false; if(token===before) render();}
}
async function advance(id,next) {
  if (!token || accepting || loading) return;
  if (next==="in_progress" && !window.confirm("Você confirmou com o passageiro que este é o local exato de embarque?")) return;
  accepting=true; render();
  const before=token;
  try {
    await request("corridas/"+encodeURIComponent(id)+"/etapa",{next,pickupConfirmed:next==="in_progress"});
    if(token===before) {
      if(next==="completed") stopTripGps();
      if(next==="in_progress" && model?.tripGpsEnabled && model.ride?.id===id) {
        model.ride.status="in_progress";
        startTripGps();
      }
      message(next==="completed"?"Corrida encerrada.":"Etapa registrada.");
    }
  } catch(e){if(token===before)failure(e);}
  finally {accepting=false;if(token===before){render();await refresh();}}
}
async function confirmPayment(id) {
  if (!token || accepting || loading) return;
  accepting = true; render();
  const before = token;
  try {
    await request("corridas/"+encodeURIComponent(id)+"/recebido",{});
    if (token===before) message("Pagamento confirmado.");
  } catch (e) { if (token===before) failure(e); }
  finally { accepting=false; if (token===before) { render(); await refresh(); } }
}
function pingPosition() {
  if (!online || !token || !navigator.geolocation) return;
  navigator.geolocation.getCurrentPosition((pos) => {
    if (!online || !token) return;
    if (!Number.isFinite(pos.coords.accuracy) || pos.coords.accuracy > 80) return;
    request("posicao",{latitude:pos.coords.latitude,longitude:pos.coords.longitude,accuracy:pos.coords.accuracy}).catch(()=>{});
  }, () => {}, {enableHighAccuracy:true,maximumAge:10000,timeout:8000});
}
async function take(id) {
  if (accepting || loading || !token || !$("vehicles").value) return;
  accepting = true; render();
  const before = token;
  try {
    await request("ofertas/" + encodeURIComponent(id) + "/aceitar",{vehicleId:$("vehicles").value});
    if (before === token) message("Corrida aceita.");
  } catch (e) {if (before === token) failure(e);}
  finally {accepting = false; if (before === token) {render(); await refresh();}}
}
$("login").addEventListener("submit", async (e) => {
  e.preventDefault(); $("enter").disabled = true; message("");
  const password = $("password").value; $("password").value = "";
  try {
    const signed = await request("sessao",{email:$("email").value,password});
    token = signed.accessToken;
    if(signed.mode==="documents"){
      $("login").hidden=true; $("documents").hidden=false;
      await loadDocuments();
    } else await refresh();
  } catch (e) { failure(e,true); }
  finally { $("enter").disabled = false; }
});
$("logout").addEventListener("click", async () => {
  if (online && token) await request("disponibilidade",{available:false}).catch(()=>{});
  logout(); message("Você saiu do painel.");
});
$("refresh").addEventListener("click", () => {message(""); return refresh();});
$("pix-save")?.addEventListener("click", async () => {
  if (!token) return;
  try {
    const saved = await request("chave-pix",{pixKey:$("pix-key").value});
    if (model) model.pixKey = saved.pixKey;
    message("Chave Pix salva.");
  } catch (e) { failure(e); }
});
$("fee-receipt-send")?.addEventListener("click", async () => {
  const file = $("fee-receipt").files?.[0];
  if (!token || !file) { message("Escolha o comprovante da diária."); return; }
  try {
    const receiptBase64 = await fileToBase64(file);
    await request("diaria",{mime:file.type,receiptBase64});
    message("Comprovante enviado. Aguarde a confirmação da Central.");
    await refresh();
  } catch (e) { failure(e); }
});
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result || "");
      const comma = text.indexOf(",");
      resolve(comma >= 0 ? text.slice(comma + 1) : text);
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}
document.addEventListener("visibilitychange",refresh);
window.setInterval(refresh,10000);
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/motorista/sw.js").catch(() => {});

let recoveryCode = "";
function recoveryView(view) {
  for (const name of ["login","recover","reset"]) $(name).hidden = name !== view;
}
function returnLogin() {
  recoveryCode = "";
  $("reset").reset();
  recoveryView("login");
  message("");
}
$("forgot").addEventListener("click", () => {
  $("recover-email").value = $("email").value;
  recoveryView("recover"); message(""); $("recover-email").focus();
});
$("recover-back").addEventListener("click",returnLogin);
$("reset-back").addEventListener("click",returnLogin);
$("recover").addEventListener("submit",async e => {
  e.preventDefault();
  const btn = e.submitter; if (btn) btn.disabled = true;
  try {
    await request("senha/recuperar",{email:$("recover-email").value});
    message("Se houver cadastro com esse e-mail, você receberá um link. Confira o spam e abra no mesmo navegador.");
  } catch {message("Não foi possível solicitar o link agora. Tente novamente mais tarde.");}
  finally { if(btn) btn.disabled = false; }
});
$("reset").addEventListener("submit",async e => {
  e.preventDefault();
  const password = $("new-password").value;
  if (password !== $("confirm-password").value) {message("As senhas não são iguais."); return;}
  if (new TextEncoder().encode(password).length > 72) {message("A senha é longa demais. Use até 72 bytes."); return;}
  const btn = e.submitter; if (btn) btn.disabled = true;
  try {
    await request("senha/redefinir",{code:recoveryCode,password});
    returnLogin(); message("Senha alterada. Entre com a nova senha."); $("email").focus();
  } catch (err) {
    returnLogin();
    message(err.status === 422 ? "A senha não foi aceita. Solicite outro link e escolha uma senha diferente." :
       "Não foi possível alterar a senha. Solicite um novo link e abra neste mesmo navegador.");
  } finally { if(btn) btn.disabled = false; }
});
{
  const params = new URLSearchParams(location.search);
  const hash = new URLSearchParams(location.hash.slice(1));
  if (params.has("code") || params.has("error") || hash.has("error") || hash.has("access_token")) {
    recoveryCode = params.get("code") || "";
    history.replaceState(null,"","/motorista/");
    if (recoveryCode) {recoveryView("reset"); $("new-password").focus();}
    else message("Este link não é válido ou expirou. Solicite outro em Esqueci minha senha.");
  }
}

{
  const toggles = Array.from(document.querySelectorAll(".password-toggle"));
  function visibility(button, show) {
    const input = document.getElementById(button.getAttribute("aria-controls"));
    input.type = show ? "text" : "password";
    button.setAttribute("aria-pressed",String(show));
  }
  function maskAll() { toggles.forEach(button => visibility(button,false)); }
  for (const button of toggles) {
    button.addEventListener("click",() => visibility(button,button.getAttribute("aria-pressed") !== "true"));
  }
  for (const id of ["login","reset","pin-login"]) $(id).addEventListener("submit",maskAll,{capture:true});
  for (const id of ["forgot","recover-back","reset-back","logout"]) $(id).addEventListener("click",maskAll);
  document.addEventListener("visibilitychange", () => {if(document.hidden) maskAll();});
}

// The main application collects the four basic documents; profile photo after basic submission.
// Supplemental uploads stay on a separate, authenticated link given by Central.
const complementaryMode = new URLSearchParams(location.search).get("documentos")==="complementares";
const basicDocumentKinds = new Set(["cnh_ear","vehicle_registration","background_state","residence_proof"]);
const documentTypes = [
  [
    "driver_photo",
    "Foto de perfil (JPG/PNG, para identificação pelo passageiro após aceitar a corrida)"
  ],
  [
    "cnh_ear",
    "CNH definitiva categoria B ou superior com EAR"
  ],
  [
    "vehicle_registration",
    "CRLV vigente do veículo"
  ],
  [
    "background_state",
    "Certidão de antecedentes criminais estadual"
  ],
  [
    "background_federal",
    "Certidão de antecedentes criminais federal"
  ],
  [
    "inss_contribution",
    "Comprovação de inscrição regular como contribuinte individual do INSS"
  ],
  [
    "residence_proof",
    "Comprovante de residência emitido há até três meses"
  ],
  [
    "passenger_accident_insurance",
    "Seguro APP vigente do veículo"
  ],
  [
    "municipal_driver_registration",
    "Comprovante de licenciamento ou registro municipal aplicável"
  ]
];
const documentStatus = {pending:"Recebido, aguardando análise.",approved:"Aprovado.",rejected:"Não aprovado. Envie outro arquivo.",expired:"Vencido. Envie um documento atualizado."};
let documentsBusy = false;
async function loadDocuments() {
  if(!token || $("documents").hidden) return;
  const before=token;
  try {
    const page=await request("documentos");
    if(before!==token || $("documents").hidden) return;
    $("docs-state").textContent=page.exceptionUntil ?
      "Envie os documentos pendentes até "+new Date(page.exceptionUntil).toLocaleDateString("pt-BR",{timeZone:"America/Sao_Paulo"})+"." :
      page.status==="approved" ?
      "Revisão documental concluída. A operação depende da liberação da central. Saia e entre novamente para conferir o painel." :
      "Envie os documentos básicos e acompanhe a análise da Central. O cadastro não libera corridas automaticamente.";
    if(complementaryMode){
      $("docs-extra-heading").textContent="2. Complementação solicitada pela Central";
      $("docs-extra-intro").textContent="Use este espaço somente para enviar os documentos complementares que a Central solicitou. A equipe conferirá os requisitos antes da liberação para corridas.";
      $("docs-continue").textContent="Enviar complementação";
    }
    const docs=page.documents||{};
    const received=([kind])=>["pending","approved"].includes(docs[kind]);
    const basics=documentTypes.filter(([kind])=>basicDocumentKinds.has(kind)), extra=documentTypes.filter(([kind])=>!basicDocumentKinds.has(kind)&&(complementaryMode||kind==="driver_photo"));
    const basicCount=basics.filter(received).length, extraCount=extra.filter(received).length;
    $("docs-basic-progress").textContent=basicCount+" de "+basics.length+" documentos básicos recebidos.";
    $("docs-extra-progress").textContent="("+extraCount+"/"+extra.length+" recebidos)";
    $("docs-basic-received").hidden=basicCount!==basics.length||page.status==="approved";
    $("docs-before-rides").hidden=!complementaryMode&&basicCount!==basics.length;
    const renderDocument=([kind,label])=>{
      const row=document.createElement("section"); row.className="document-row";
      const title=document.createElement("h3");title.textContent=label;
      const status=document.createElement("p");status.textContent=documentStatus[docs[kind]] || "Nenhum arquivo recebido.";
      row.append(title,status);
      if(page.canSubmit && !["pending","approved"].includes(docs[kind])){
        const form=document.createElement("form"), file=document.createElement("input"), btn=document.createElement("button");
        file.type="file";file.required=true;file.accept=kind==="driver_photo"?"image/jpeg,image/png":"image/jpeg,image/png,application/pdf";file.setAttribute("aria-label",label);
        btn.type="submit";btn.textContent="Enviar documento";
        form.addEventListener("submit",async event=>{
          event.preventDefault(); if(documentsBusy)return;
          const selected=file.files[0];
          if(!selected || !(kind==="driver_photo"?["image/jpeg","image/png"]:["image/jpeg","image/png","application/pdf"]).includes(selected.type)||selected.size>5*1024*1024){
            message(kind==="driver_photo"?"Escolha uma foto JPG ou PNG de até 5 MB.":"Escolha um arquivo JPG, PNG ou PDF de até 5 MB.");return;
          }
          documentsBusy=true; btn.disabled=true;
          const priorToken=token;
          try{
            const response=await fetch("/api/motorista/documentos/"+kind,{
              method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":selected.type},body:selected,
              cache:"no-store",signal:AbortSignal.timeout(25000),
            });
            if(!response.ok)throw Object.assign(new Error(),{status:response.status});
            if(priorToken===token){message("Documento recebido. Aguarde a análise.");await loadDocuments();}
          }catch(error){
            if(priorToken===token){
              if(error.status===401){logout();message("Entre novamente para enviar seus documentos.");}
              else if(error.status===409){message("Já existe um documento em análise para este item.");await loadDocuments();}
              else if([413,415].includes(error.status))message("Envie JPG, PNG ou PDF válido de até 5 MB.");
              else {message("Não confirmei o envio. Confira a situação antes de reenviar.");await loadDocuments();}
            }
          }finally{documentsBusy=false;btn.disabled=false;}
        });
        form.append(file,btn);row.append(form);
      }
      return row;
    };
    $("docs-list").replaceChildren(...basics.map(renderDocument));
    $("docs-extra-list").replaceChildren(...extra.map(renderDocument));
  }catch(error){if(before===token)failure(error);}
}
$("docs-logout").addEventListener("click",()=>{logout();message("Você saiu do painel.");});
$("docs-later").addEventListener("click",()=>{logout();message("Seus documentos enviados permanecem salvos. Entre com seu PIN para continuar depois.");});
$("docs-continue").addEventListener("click",()=>{$("docs-before-rides").open=true;$("docs-before-rides").querySelector("summary").focus();$("docs-before-rides").scrollIntoView({behavior:"smooth",block:"start"});});
$("docs-refresh").addEventListener("click",()=>{message("");return loadDocuments();});

let pinMode=false, invitation="";
const inviteHash=new URLSearchParams(location.hash.slice(1));
if(inviteHash.has("ativar")){
  invitation=inviteHash.get("ativar")||"";
  history.replaceState(null,"","/motorista/");
}
function pinPage(){
  $("login").hidden=true; $("pin-login").hidden=false;
  $("pin-confirm-wrap").hidden=!invitation;
  $("pin-confirm").required=Boolean(invitation);
  $("pin-title").textContent=invitation?"Ativar meu aparelho":"Entrar no meu cadastro";
  $("pin-guide").textContent=invitation?"Informe seu CPF e escolha um PIN de 4 dígitos neste navegador.":
    "Informe seu CPF e PIN no aparelho já ativado. No primeiro acesso com CPF, ele será associado ao seu cadastro. Acompanhe a análise e complete os documentos, sem refazer a inscrição.";
  $("pin-enter").textContent=invitation?"Criar PIN":"Entrar";
}
void request("pin/config").then(p=>{
  if(p.enabled && $("recover").hidden && $("reset").hidden){
    pinMode=true; if(!token)pinPage();
  }
}).catch(()=>{if(invitation)message("Ativação indisponível agora. Guarde o link e tente mais tarde.");});
$("pin-login").addEventListener("submit",async e=>{
  e.preventDefault();
  const pin=$("pin-value").value, cpf=$("pin-cpf").value.replace(/\D/g,"");
  if(cpf.length!==11){message("Informe seu CPF com 11 números.");return;}
  for(const size of [9,10]){let total=0;for(let i=0;i<size;i++)total+=Number(cpf[i])*(size+1-i);const digit=(total*10)%11;if(/^(\d)\1{10}$/.test(cpf)||(digit===10?0:digit)!==Number(cpf[size])){message("Confira o CPF informado.");return;}}
  if(invitation && pin!==$("pin-confirm").value){message("Os dois PINs precisam ser iguais.");return;}
  $("pin-value").value=""; $("pin-confirm").value=""; $("pin-cpf").value="";
  $("pin-enter").disabled=true;message("");
  try{
    if(invitation) {
      await request("pin/ativar",{invitation,pin});
      invitation="";pinPage();
    }
    const result=await request("pin/entrar",{pin,cpf});
    token=result.accessToken;
    if(result.mode==="documents"){
      $("pin-login").hidden=true;$("documents").hidden=false;await loadDocuments();
    } else await refresh();
  }catch(error) {
    message(error.status===401?"CPF ou PIN não conferiu, ou este aparelho não foi ativado.":
      error.status===400?"Confira seu CPF e PIN e tente novamente.":
      error.status===423?"Acesso bloqueado. Peça um novo link de ativação à central.":
      error.status===410?"Esse link expirou ou já foi usado. Peça outro à central.":
      "Não consegui abrir o painel agora. Tente mais tarde.");
  }finally{$("pin-enter").disabled=false;}
});


$("web-photo-consent-button").addEventListener("click",async()=>{
 if(!model?.webConsentEnabled)return;
 try { await request("consentimento-foto-web",{consent:!model.photoConsent});await refresh(); }catch(e){failure(e);}
});
