"use strict";
const $ = (id) => document.getElementById(id);
const money = new Intl.NumberFormat("pt-BR", {style:"currency",currency:"BRL"});
let token = "", model = null, loading = false, accepting = false;
const message = (s) => { $("message").textContent = s; };
const price = (n) => n == null ? "Valor indisponível" : money.format(Number(n)/100);
function logout() {
  token = ""; model = null;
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
    409:"Essa oferta não está mais disponível para você.",429:"Muitas tentativas. Aguarde um pouco."})[e.status] ||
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
  $("ride-status").textContent = ride ? ({accepted:"Você aceitou esta corrida.",arriving:"A caminho do embarque.",in_progress:"Viagem iniciada."})[ride.status] || "" : "";
  $("pickup").textContent = ride?.pickup_label ?? "";
  $("destination").textContent = ride?.destination_label ?? "";
  $("fare").textContent = ride ? price(ride.fare_quote_cents) : "";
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
    const result = await request("painel");
    if (before === token) {model = result; render();}
  } catch (e) { if (before === token) failure(e); }
  finally {loading = false; $("refresh").disabled = false;}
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
$("logout").addEventListener("click", () => {logout(); message("Você saiu do painel.");});
$("refresh").addEventListener("click", () => {message(""); return refresh();});
document.addEventListener("visibilitychange",refresh);
window.setInterval(refresh,10000);
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/motorista/sw.js").catch(() => {});
