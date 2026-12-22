"use strict";
const $ = (id) => document.getElementById(id);
const money = new Intl.NumberFormat("pt-BR", {style:"currency",currency:"BRL"});
let token = "", model = null, loading = false, accepting = false, online = false, presenceBusy = false;
let gpsRide = "", gpsWatch = null, gpsLast = 0, gpsBusy = false;
function stopTripGps(note = "") {
  if (gpsWatch !== null) navigator.geolocation.clearWatch(gpsWatch);
  gpsWatch = null; gpsRide = "";
  $("trip-gps-button").textContent = "Compartilhar trajeto";
  $("trip-gps-status").textContent = note;
}
function startTripGps() {
  const id = model?.ride?.id;
  if (!token || !id || !model?.tripGpsEnabled || model.ride.status !== "in_progress") return;
  if (!window.isSecureContext || !navigator.geolocation) {
    stopTripGps("Localização indisponível neste navegador."); return;
  }
  gpsRide = id; gpsLast = 0;
  $("trip-gps-status").textContent = "Aguardando localização. Mantenha o painel aberto.";
  $("trip-gps-button").textContent = "Parar compartilhamento";
  gpsWatch = navigator.geolocation.watchPosition(async (pos) => {
    if (id !== gpsRide || !token || document.hidden || gpsBusy || Date.now() - gpsLast < 8000) return;
    if (Date.now()-pos.timestamp > 15000 || pos.coords.accuracy > 50) {
      $("trip-gps-status").textContent="Aguardando um sinal de GPS mais preciso."; return;
    }
    gpsLast = Date.now(); gpsBusy = true;
    try {
      const got = await request("corridas/"+encodeURIComponent(id)+"/localizacao",{
        latitude:pos.coords.latitude,longitude:pos.coords.longitude,accuracy:pos.coords.accuracy,
      });
      if (id===gpsRide && got.saved) $("trip-gps-status").textContent="Trajeto sendo registrado. Mantenha o painel aberto.";
    } catch(e) {
      if (id===gpsRide) {
        if ([401,403,404].includes(e.status)) stopTripGps("Compartilhamento interrompido.");
        else $("trip-gps-status").textContent="Sem conexão para enviar o GPS.";
      }
    } finally {gpsBusy=false;}
  }, () => stopTripGps("Autorize a localização para registrar o trajeto."),{
    enableHighAccuracy:true,maximumAge:0,timeout:15000,
  });
}
$("trip-gps-button").addEventListener("click", () => {
  if (gpsWatch===null) startTripGps(); else stopTripGps("Compartilhamento pausado.");
});
const message = (s) => { $("message").textContent = s; };
const price = (n) => n == null ? "Valor indisponível" : money.format(Number(n)/100);
function logout() {
  stopTripGps();
  token = ""; model = null; online = false;
  $("panel").hidden = true; $("login").hidden = false;
  ["driver","pickup","destination","fare","ride-status","empty"].forEach(id => $(id).textContent = "");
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
function render() {
  if (!model) return;
  $("login").hidden = true; $("panel").hidden = false;
  $("driver").textContent = model.driverCode || "Motorista";
  const current = $("vehicles").value;
  $("vehicles").replaceChildren(...model.vehicles.map(v => {
    const opt = document.createElement("option"); opt.value = v.id;
    opt.textContent = [v.make,v.model,v.plate].filter(Boolean).join(" · "); return opt;
  }));
  if (model.vehicles.some(v => v.id === current)) $("vehicles").value = current;
  $("active").hidden = !model.ride;
  const ride = model.ride;
  const canShare = model.tripGpsEnabled && ride?.status === "in_progress";
  $("trip-gps").hidden = !canShare;
  if (gpsRide && (!canShare || gpsRide!==ride.id)) stopTripGps();
  $("ride-status").textContent = ride ? ({accepted:"Você aceitou esta corrida.",arriving:"Chegada registrada. Confirme o local com o passageiro.",in_progress:"Viagem iniciada."})[ride.status] || "" : "";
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
  $("ride-action").replaceChildren();
  if (ride) {
    const next = ({accepted:"arriving",arriving:"in_progress",in_progress:"completed"})[ride.status];
    if(next) {
      const action = document.createElement("button");
      action.type="button";
      action.textContent=({arriving:"Cheguei ao embarque",in_progress:"Confirmar local e iniciar",completed:"Encerrar corrida"})[next];
      action.disabled=accepting;
      action.addEventListener("click",()=>advance(ride.id,next));
      $("ride-action").append(action);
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
  if (!token || loading || accepting || document.hidden) return;
  loading = true; $("refresh").disabled = true;
  const before = token;
  try {
    if (online && !presenceBusy) {
      await request("disponibilidade",{available:true,vehicleId:$("vehicles").value});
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
      message(next==="completed"?"Corrida encerrada.":"Etapa registrada.");
    }
  } catch(e){if(token===before)failure(e);}
  finally {accepting=false;if(token===before){render();await refresh();}}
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
    token = (await request("sessao",{email:$("email").value,password})).accessToken;
    await refresh();
  } catch (e) { failure(e,true); }
  finally { $("enter").disabled = false; }
});
$("logout").addEventListener("click", async () => {
  if (online && token) await request("disponibilidade",{available:false}).catch(()=>{});
  logout(); message("Você saiu do painel.");
});
$("refresh").addEventListener("click", () => {message(""); return refresh();});
document.addEventListener("visibilitychange",refresh);
window.setInterval(refresh,10000);
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/motorista/sw.js").catch(() => {});
