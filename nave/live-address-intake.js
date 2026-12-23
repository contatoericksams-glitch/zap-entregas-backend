"use strict";
const folded=s=>s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim();
const salutation=/^(?:(?:oi|olá|ola)(?:[,!\s]+(?:bom dia|boa tarde|boa noite))?|bom dia|boa tarde|boa noite)(?:\s+nave)?(?=$|[!,.?\s])/iu;
const street=/^(?:rua|r\.?|avenida|av\.?|travessa|tv\.?|alameda|estrada|rodovia)\s+/i;
const apparentPoi=/^(?:igreja|paroquia|capela|churrascaria|restaurante|mercado|supermercado|atacadao|atacadista|atacadista|farmacia|hospital|upa|posto|escola|colegio|creche|universidade|shopping|hotel|academia|parque|praca|teatro|terminal|rodoviaria|clube|clinica|laboratorio|loja|prefeitura|max(?: atacadista)?|poupa ?tempo)\b/;
function intakeText(text){
  const raw=text.trim(), hi=raw.match(salutation);
  const body=hi?raw.slice(hi[0].length).replace(/^[\s,!.?]+/,""):raw;
  const plain=folded(body).replace(/[.?!]+$/,"");
  const greeting=Boolean(hi)&&(!plain||/^(?:tudo bem|tudo bom|como vai|beleza)$/.test(plain));
  const clean=body.replace(/^nave[,!\s]+/iu,"");
  const pair=clean.match(/^(?:(?:pode )?me pega|estou|t[oô])\s+(?:na|no|em)\s+(.+?)\s+e\s+(?:me leva|quero ir|vou)\s+(?:pra|pro|para|até|a|ao|à|na|no)\s+(.+)$/iu);
  if(pair&&!/[?]|\b(?:nao|talvez|se)\b/.test(folded(clean)))
    return {greeting:false,pickup:pair[1].trim().replace(/^(?:a|o)\s+/iu,""),destination:pair[2].trim().replace(/^(?:a|o)\s+/iu,""),value:pair[1].trim()};
  const pickup=clean.match(/^(?:embarque\s*[:=-]|(?:(?:pode )?me pega|estou|t[oô])\s+(?:na|no|em))\s*(.+)$/iu);
  const destination=clean.match(/^(?:destino\s*[:=-]|(?:(?:eu\s+)?(?:quero|queria|preciso)\s+ir|vou|me leva)\s+(?:pra|pro|para|até|a|ao|à|na|no))\s*(.+)$/iu);
  const value=(pickup?.[1]??destination?.[1]??clean.replace(/^endere[cç]o\s*[:=-]\s*/iu,"")).trim().replace(/^(?:a|o)\s+/iu,"");
  return {greeting,pickup:pickup?value:null,destination:destination?value:null,value};
}
function publicNameAllowed(hint){
  return apparentPoi.test(folded(hint));
}
function recoveryAddress(parsed){
  return parsed&&{query:parsed.fullQuery??parsed.name,city:parsed.city};
}
function composeDistrict(pending,text){
  if(!pending||typeof pending.query!=="string"||!street.test(pending.query))return null;
  const m=text.match(/^(?:(?:é|fica)\s+(?:no|na)\s+)?(?:bairro|jardim|vila)\s+([\p{L} .'-]{2,48})$/iu);
  if(!m||/\b(?:cpf|telefone|whatsapp|minha|meu|documento)\b/.test(folded(m[1])))return null;
  return [pending.query,text.replace(/^(?:é|fica)\s+(?:no|na)\s+/iu,""),pending.city].join(", ");
}
module.exports={intakeText,publicNameAllowed,recoveryAddress,composeDistrict};
