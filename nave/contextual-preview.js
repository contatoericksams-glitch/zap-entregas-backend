"use strict";
const {catalog}=require("./local-address");
const fold=s=>s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim();
const clean=s=>s.trim().replace(/^[\s,:;.!?]+|[\s,:;.!?]+$/g,"").replace(/^(?:a|o)\s+/i,"");
const publicPoints=[
 // https://acit.org.br/associados/churrascaria-4-irmaos/
 [/^(?:churrascaria\s+)?(?:4|quatro)\s+irm[aã]os?$/iu,"Churrascaria 4 Irmãos, Rua Minas Gerais, 65, Jardim Porto Alegre, Toledo"],
 [/^(?:a )?(?:rodoviária|rodoviaria)(?: de toledo)?$/i,"Rodoviária de Toledo, Rua Barão do Rio Branco, 2526, Centro, Toledo"],
 [/^(?:o )?poupa\s?tempo(?: paraná)?$/i,"Poupatempo Paraná, Rua Barão do Rio Branco, 2451, Centro, Toledo"],
 [/^max(?: atacadista)?$/i,"Max Atacadista, Avenida Ministro Cirne Lima, 4022, Jardim Tocantins, Toledo"],
 [/^(?:a )?prefeitura(?: de toledo)?$/i,"Prefeitura de Toledo, Rua Raimundo Leonardi, 1586, Centro, Toledo"],
];
const streetPrefix=/^(?:rua|r\.?|avenida|av\.?|travessa|tv\.?|alameda|estrada|rodovia)\s+/iu;
const citySuffix=/\s*,?\s+(novo sobradinho|ouro verde(?: do oeste)?|toledo)(?:\s*[,/-]?\s*pr)?$/iu;
function streetParts(input){
 const text=clean(input), area=text.match(citySuffix)?.[1]??"";
 const address=text.replace(citySuffix,"").trim();
 if(!streetPrefix.test(address))return null;
 const groups=address.match(/^(.+?)(?:[ ,]+(?:n[º°.°]|n[uú]mero|nro)?\s+|[ ,]+)(\d{1,6}[a-z]?)(?:[ ,]+([^\d]*))?$/iu);
 return groups&&groups[1].replace(streetPrefix,"").length>1?{base:groups[1]+" "+groups[2],detail:groups[3]??"",area}:{base:address,detail:"",area,needsNumber:true};
}
function point(input){
  const q=clean(input);
  const known=publicPoints.find(([a])=>a.test(q));
  if(known)return {label:known[1]};
  if(!q||q.length>120||!/^[\p{L}\d\s.,º°'-]+$/u.test(q))return {};
  // A trailing extra numeric token could be a pasted amount or another number.
  // Offer only a verified street/number, without accepting it on the passenger's behalf.
  const extraNumber=streetPrefix.test(q)&&q.match(/^(.+?\s+\d{1,6}[a-z]?)\s+\d{1,6}(?:[.,]\d{1,6})?$/iu);
  if(extraNumber){
    const proposed=catalog.search(extraNumber[1]);
    if(proposed.kind==="point"&&proposed.point?.label&&proposed.point?.num)
      return {candidate:proposed.point.label,detail:"Veio um número extra na mensagem. É "+proposed.point.label+" mesmo?"};
    return {detail:"Veio mais de um número. Qual é o número do imóvel e o bairro?"};
  }
  const split=streetParts(q);
  if(!split){
    const result=catalog.search(q);
    if(result.kind==="point"&&result.point?.label&&result.point?.num)return {label:result.point.label};
    const labels=result.kind==="places"?result.options.map(x=>x.p.label).slice(0,3):[];
    return {detail:labels.length?"Encontrei "+labels.join(" ou ")+". Qual deles?":"Não achei esse lugar. Você sabe o nome da rua, o bairro ou outro ponto conhecido?"};
  }
  const result=catalog.search(q);
  if(result.kind==="point"&&result.point?.num&&result.point?.label)return {label:result.point.label};
  if(!split.needsNumber&&split.detail){
    const alternate=catalog.search([split.base,split.area].filter(Boolean).join(", "));
    if(alternate.kind==="point"&&alternate.point?.sub&&alternate.point?.num){
      return {candidate:alternate.point.label,detail:"O cadastro mostra "+alternate.point.label+". O bairro está diferente do que você informou. É esse mesmo ou quer corrigir?"};
    }
  }
  if(result.kind==="streets"){
    const names=[...new Set(result.options.map(r=>r.name))].slice(0,3);
    if(names.length===1&&!/\d/.test(q))return {detail:"Encontrei "+names[0]+". Qual é o número?"};
    if(names.length)return {detail:"Encontrei "+names.join(" ou ")+". Pode confirmar o nome da rua e o número?"};
  }
  return {detail:"Não achei esse número com segurança. Me diz o bairro certo, sem precisar repetir a rua."};
}
const lead=/^(?:nave[,!\s]+)?(?:(?:quero|queria|preciso) ir\s+|(?:me leva|vou|vamos)(?:\s+(?:l[aá]|ali))?\s+)?(?:pra|pro|para|até|na|no|ao|à)\s+/iu;
const origin=/^(?:(?:me pega|pode me pegar|estou|tô|to)\s+(?:na|no|em)|embarque\s*:|saindo\s+(?:da|do|de))\s*/iu;
function summary(s){
  return "Embarque: "+s.pickup+"\nDestino: "+s.destination;
}
function write(s, updates, hello="",explicit=false){
  let issue="";
  s.alternates??={};
  for(const [key,value] of Object.entries(updates)){
    const found=point(value);
    (s.lookupInputs??={})[key]={value,allowName:explicit||Boolean(found.label&&!streetPrefix.test(clean(value)))};
    s[key]=found.label??null;
    if(key==="pickup")s.pickupPin=null;
    s.hint[key]=found.label?null:value;
    s.alternates[key]=found.candidate??null;
    if(!found.label)issue+=(issue?"\n":"")+(key==="pickup"?"Embarque: ":"Destino: ")+(found.detail??"Pode me dizer o endereço ou nome do local?");
  }
  if(s.pickup&&s.destination){
    if(s.pickup===s.destination){
      s.destination=null;s.ask="destination";
      return hello+"O destino ficou igual ao embarque. Pra onde você vai?";
    }
    s.ask=null;
    return hello+summary(s)+"\n\nTá certo assim?";
  }
  s.ask=Object.keys(updates).find(key=>!s[key])??(s.ask&&!s[s.ask]?s.ask:!s.pickup?"pickup":"destination");
  if(issue)return hello+issue+(s.pickup?"\nEmbarque mantido: "+s.pickup:s.destination?"\nDestino mantido: "+s.destination:"");
  if(s.pickup)return hello+"Te pego em "+s.pickup+". Pra onde vamos?";
  if(s.destination)return hello+"Beleza, vamos pra "+s.destination+". Onde te pego?";
  return hello+(s.brandFlow?"Claro, vou achar uma Nave pra você. Em qual endereço você está?":"Onde te pego e pra onde vamos? Pode mandar os dois juntos.");
}

function takePublicOption(s,t,body,hi){
  const pending=s.publicOptions;
  if(!pending)return null;
  s.publicOptions=null;
  const {role,hint,options}=pending;
  if(s.phase!=="intake"||s.ask!==role||s.hint[role]!==hint||s[role]||/[?]/.test(body))return null;
  const ordinal=t.match(/^(?:(?:a |o )?opcao\s*)?([123])(?:[ºª])?$/)?.[1]
    ??(/^(?:(?:a|o) )?(?:primeir[ao])$/.test(t)?"1":/^(?:(?:a|o) )?(?:segund[ao])$/.test(t)?"2":/^(?:(?:a|o) )?(?:terceir[ao])$/.test(t)?"3":null);
  const named=options.filter(p=>fold(clean(p.name))===fold(clean(t)));
  const place=ordinal?options[Number(ordinal)-1]:named.length===1?named[0]:null;
  if(!place)return null;
  if(pending.street){
    s.hint[role]=place.name+", "+place.city;
    s.alternates[role]=null;
    return hi+place.name+", "+place.city+". Qual é o número?";
  }
  return hi+offerPublicPlace(s,role,place);
}
function contextual(s,raw){
  let body=raw.trim();
  const sal=body.match(/^(?:(?:oi|olá|ola)(?:[,!\s]+(?:bom dia|boa tarde|boa noite))?|bom dia|boa tarde|boa noite)(?=$|[,!.?\s])/iu);
  let hi="";
  if(sal){const word=sal[0].match(/bom dia|boa tarde|boa noite/iu)?.[0]??"Olá";hi=word.charAt(0).toUpperCase()+word.slice(1).toLowerCase()+"! ";body=body.slice(sal[0].length).replace(/^[,!.?\s]+/,"");}
  body=body.replace(/^nave[,!\s]+/iu,"");
  const t=fold(body).replace(/[.!?]+$/g,"").trim();
  if(/^(?:(?:quero |pode )?cancel(?:ar|a|e)(?: (?:a corrida|o pedido|o teste))?|sair(?: do)? teste|parar)$/.test(t)){
    s.phase="ended";return hi+"Tudo certo, encerrei a simulação. Não houve pedido nem cobrança.";
  }
  if(s.phase==="ended")return "Esta simulação acabou. Nenhuma corrida foi solicitada.";
  if(s.phase==="mock_arrival"){
    if(/\b(?:nao|ainda nao)\b/.test(t))return "Rafael ainda está a caminho nesta simulação.";
    if(/^(?:chegou|cheguei|(?:o )?motorista chegou|(?:o )?rafael chegou|simular chegada)$/.test(t)&&!body.includes("?")){
      s.phase="arrived";return "🚘 A sua nave chegou. Rafael está no ponto de embarque.";
    }
    return "Rafael está a caminho nesta simulação. O aviso de chegada só aparece quando o motorista marcar que chegou.";
  }
  if(s.phase==="arrived"){
    if(/^(?:embarquei|pode iniciar(?: a corrida)?|iniciar(?: corrida)?)$/.test(t)){s.phase="ongoing";return "Na simulação, a viagem começou.";}
    return "Rafael está no ponto de embarque. Quando estiver no carro, pode me avisar.";
  }
  if(s.phase==="ongoing"){
    if(/^(?:finalizar(?: corrida)?|cheguei no destino|pode encerrar)$/.test(t)){s.phase="ended";return "Chegamos! Simulação concluída, sem cobrança.";}
    return "A viagem simulada está em andamento.";
  }
  const option=takePublicOption(s,t,body,hi);
  if(option)return option;
  if(!body||/^(?:tudo bem|tudo bom|como vai|teste ia|cotar|quero uma corrida|preciso de uma corrida)$/.test(t)){
    if(s.phase==="quote")return hi+"A corrida simulada ficou em *R$ 14,00*. Quer simular a chamada do motorista?";
    return write(s,{},hi);
  }
  if(/^(?:nao|sem|talvez|e se|sera que)\b/.test(t))return (s.pickup&&s.destination?hi+summary(s)+"\n\nQual dos dois você quer corrigir?":write(s,{},hi));
  const directional=body.match(/^(?:me pega|pode me pegar)\s+(?:na|no|em)\s+(.+?)\s+e\s+(?:me leva|me leve|vamos)\s+(?:pra|pro|para|a|ao|até)\s+(.+)$/iu);
  const mixed=body.match(/^(?:(?:t[oô]|estou|me pega)\s+(?:na|no|em))\s+(.+?)\s*(?:,|;|\s+e\s+|\s+mas\s+)\s*(?:(?:quero|queria|preciso) ir|(?:troca|muda) o destino)\s+(?:pra|pro|para|a|ao|até)\s+(.+)$/iu);
  const unpunctuated=body.match(/^(?:(?:t[oô]|estou|me pega)\s+(?:na|no|em))\s+(.+?)\s*[,;]?\s+voc[eê]\s+me\s+leva\s+(?:pra|pro|para|a|ao|at[eé])\s+(.+)$/iu)
    ??body.match(/^(?:(?:t[oô]|estou|me pega)\s+(?:na|no|em))\s+(.+?)\s*[,;]?\s+(?:e\s+)?(?:vou|vamos|quero ir|queria ir|preciso ir|me leva|me leve)\s+(?:pra|pro|para|a|ao|at[eé])\s+(.+)$/iu);
  const reverse=body.match(/^(?:quero|queria|preciso) ir\s+(?:pra|pro|para|a|ao|até)\s+(.+?),?\s+saindo\s+(?:da|do|de)\s+(.+)$/iu);
  const pair=directional??mixed??unpunctuated??(reverse?[null,reverse[2],reverse[1]]:null)??body.match(/^(?:(?:quero|queria|preciso) (?:ir|sair)\s+|(?:vou|saindo)\s+)?(?:da|do|de)\s+(.+?)\s+(?:pra|pro|para|até|ate)\s+(.+)$/iu)
    ??body.match(/^embarque\s*:\s*(.+?)\s*[,;\n]?\s+destino\s*:\s*(.+)$/isu);
  if(pair&&!/\b(?:nao quero|acho que|talvez)\b/.test(t)){s.phase="intake";return write(s,{pickup:pair[1],destination:pair[2]},hi,true);}
  const edit=body.match(/^(?:na verdade[,\s]+)?(?:corrig(?:e|ir|indo)|troca(?:r)?|muda(?:r)?)\s+(?:s[oó]\s+)?(?:o\s+)?(embarque|origem|destino)(?:\s*(?::|para|pra|é)\s*(.*))?$/iu);
  if(edit){
    const key=edit[1].toLowerCase()==="destino"?"destination":"pickup";
    s.phase="intake";
    if(edit[2])return write(s,{[key]:edit[2]},hi,true);
    s[key]=null;if(key==="pickup")s.pickupPin=null;s.hint[key]=null;if(s.alternates)s.alternates[key]=null;s.ask=key;
    return hi+(key==="pickup"?"Onde te pego então?":"Qual é o destino certo?")+" Mantive "+(key==="pickup"?(s.destination?"o destino.":"o restante."):(s.pickup?"o embarque.":"o restante."));
  }
  if(/^(?:(?:na verdade)[,\s]+)?(?:troca(?:r)?|muda(?:r)?|corrige|corrigir)\b/.test(t))return hi+"Você quer mudar o embarque ou o destino?";
  const changed=body.match(/^na verdade[,:\s]+(.+)$/iu)?.[1]??body;
  const leadText=changed.replace(/^(?:isso(?: mesmo)?|certinho|sim)[,;]\s*/iu,"");
  if(origin.test(changed)){s.phase="intake";return write(s,{pickup:changed.replace(origin,"")},hi,true);}
  if(lead.test(leadText)||/^destino\s*:/iu.test(leadText)){s.phase="intake";return write(s,{destination:leadText.replace(lead,"").replace(/^destino\s*:\s*/iu,"")},hi,true);}
  if(s.phase==="quote"){
    if(s.brandFlow&&/\b(?:cartao|dinheiro|credito|debito)\b/.test(t))return hi+"Por enquanto, a NAVE só aceita Pix. Quer seguir?";
    if(/^(?:pode chamar(?: (?:um|o) motorista)?|cham(?:a|e|ar)(?: (?:um|o) motorista)?|sim(?: pode chamar)?|pode sim|manda vir|quero(?: simular)?|vamos nessa)$/.test(t)&&!body.includes("?") || s.brandFlow&&/^(?:pode ser no pix|pix|vou de pix)$/.test(t)&&!body.includes("?")){
      s.phase="mock_arrival";
      if(s.brandFlow)return hi+"🚘 *Rafael aceitou sua corrida!*\n*Motorista:* Rafael · ⭐ 4,9\n*Carro:* Chevrolet Onix prata\n*Placa:* DEMO-01\n\nEle tá a caminho. Te aviso quando chegar.";
      return hi+"Rafael aceitou sua corrida e está a caminho. Ele é o motorista fictício da simulação.";
    }
    return hi+(s.brandFlow?"Fica *R$ 14,00*. Por enquanto, o pagamento é só via Pix. Posso chamar sua Nave?":"A corrida simulada ficou em *R$ 14,00*. Quer que eu simule a chamada do motorista?");
  }
  if(s.pickup&&s.destination){
    if(/^(?:sim|isso(?: mesmo)?|confir(?:mo|mado)|(?:ta|esta) (?:certo|certinho)|pode(?: confirmar)?|certinho|perfeito|exatamente|fechado)(?:[,\s]+(?:pode confirmar|isso mesmo|ta certo|certinho))?$/.test(t)&&!body.includes("?")){
      s.phase="quote";if(s.brandFlow)return hi+"Fechado! Fica *R$ 14,00* na prévia. Por enquanto, o pagamento é só via Pix. Posso chamar sua Nave?";return hi+"Fechado! A corrida simulada ficou em *R$ 14,00*. Quer que eu chame um motorista fictício?";
    }
    return hi+summary(s)+"\n\nEstá certo ou quer corrigir o embarque ou o destino?";
  }
  if(s.ask&&s.alternates?.[s.ask]&&!body.includes("?")&&/^(?:sim|isso(?: mesmo)?|e esse(?: mesmo)?|e ai(?: mesmo)?|exatamente|certinho|correto|confirmo|certinho)$/.test(t)){
    const key=s.ask;s[key]=s.alternates[key];s.alternates[key]=null;s.hint[key]=null;
    return write(s,{},hi);
  }
  const pending=s.ask&&s.hint[s.ask]&&streetParts(s.hint[s.ask]);
  if(pending){
    const fix=body.replace(/^(?:na verdade[, ]+)?(?:[ée] (?:no|na|em) |(?:fica|é) no |(?:o )?bairro (?:[ée] )?)/iu,"");
    if(pending.needsNumber&&/^(?:n[uú]mero\s+)?\d{1,6}[a-z]?$/i.test(fix))
      return write(s,{[s.ask]:[pending.base,fix,pending.area].filter(Boolean).join(", ")},hi);
    if(!pending.needsNumber&&/^(?:jd\.?|jardim|bairro|vila|vl\.?)\s+\p{L}[\p{L} .'-]{1,64}$/iu.test(fix))
      return write(s,{[s.ask]:[pending.base,fix,pending.area].filter(Boolean).join(", ")},hi);
    if(!pending.needsNumber&&fix!==body&&/^[\p{L} .'-]{2,65}$/u.test(fix))
      return write(s,{[s.ask]:[pending.base,fix,pending.area].filter(Boolean).join(", ")},hi);
    if(!pending.needsNumber&&!streetPrefix.test(fix)&&/^[\p{L} .'-]{2,58}$/u.test(fix)&&!/[?!]/.test(body)&&!/^(?:oi|sim|nao|isso|obrigado|valeu|qual|quanto|onde)\b/.test(t)){
      const q=[pending.base,fix,pending.area].filter(Boolean).join(", ");
      return write(s,{[s.ask]:q},hi);
    }
    if(/^(?:nao|outro|trocar|corrigir|valeu|obrigado)\b/.test(t))
      return hi+"Mantive o que você já mandou. Qual é o bairro certo ou o novo endereço?";
  }
  if(/^(?:quanto|qual|como|onde)\b/.test(t)||body.includes("?"))return write(s,{},hi);
  if(/^\p{L}/u.test(body))return write(s,{[s.ask??(s.brandFlow&&streetPrefix.test(body)?"pickup":"destination")]:body},hi);
  return write(s,{},hi);
}
function pickupPin(s,location){
  if(["mock_arrival","arrived","ongoing","ended"].includes(s.phase))return "Já existe uma viagem na prévia. Não alterei o embarque.";
  const lat=location?.latitude,lng=location?.longitude;
  if(typeof lat!=="number"||typeof lng!=="number"||!Number.isFinite(lat)||!Number.isFinite(lng)||lat< -26.5||lat> -24.4||lng< -55.7||lng> -52.4)
    return "Esse pino não parece estar na região atendida. Pode mandar outro ou escrever onde te pego?";
  s.phase="intake";
  s.publicOptions=null;
  s.pickup=catalog.describePin({lat,lng})??"Pino que você compartilhou (endereço escrito não identificado)";
  s.pickupPin={lat,lng};
  s.hint.pickup=null;
  if(s.alternates)s.alternates.pickup=null;
  s.ask=s.destination?null:"destination";
  return s.destination?summary(s)+"\n\nConfirma esse ponto de embarque e o destino?":"Recebi o pino de embarque. Pra onde vamos? Pode escrever o endereço ou o nome do lugar.";
}
function offerPublicPlace(s,role,place){
  const other=role==="pickup"?"destination":"pickup";
  if(s[role]||s.phase!=="intake"||!s.hint[role]||place.label===s[other])return null;
  if(place.options){
    const options=place.options.filter(p=>p.label!==s[other]).slice(0,2);
    if(options.length<2)return options.length?offerPublicPlace(s,role,options[0]):null;
    s.publicOptions={role,hint:s.hint[role],options};
    return "Encontrei mais de um resultado no Google Maps:\n"+options.map((p,i)=>(i+1)+". "+p.label+"\n"+p.source).join("\n")+"\nQual deles? Pode responder 1, 2 ou o nome da unidade.";
  }
  s.publicOptions=null;
  s.alternates??={};
  s.alternates[role]=place.label;
  s.ask=role;
  const subject=role==="pickup"?"É aí que te pego?":"É esse o destino?";
  return "Achei no Google Maps: *"+place.label+"*. "+subject+"\nGoogle Maps: "+place.source;
}
function preferGooglePlaces(s,items){
  if(!items.length)return null;
  const chosen=items.filter(({role,place})=>!place.streetOnly&&!place.streetOptions&&place.label!==s[role==="pickup"?"destination":"pickup"]);
  if(!chosen.length){
    const suggestion=items.find(({role,place})=>!s[role]&&place.streetOptions&&s.ask===role);
    if(suggestion){
      const {role,place,value}=suggestion;
      const options=place.streetOptions;
      s.publicOptions={role,hint:s.hint[role]??value,options,street:true};
      return "Sugestões do Google Maps:\n"+options.map((p,i)=>(i+1)+". "+p.label+"\n"+p.source).join("\n")+"\nQual é a rua? Pode responder pelo número da opção.";
    }
    const partial=items.find(({role,place})=>!s[role]&&place.streetOnly&&s.ask===role);
    if(!partial)return null;
    const {street,city,number}=partial.place.streetOnly;
    const other=partial.role==="pickup"?"destination":"pickup";
    return "No Google Maps, achei "+street+" em "+city+", mas não confirmei o nº "+number+". Você tem o CEP ou um ponto de referência perto desse número?"+(s[other]?"\n"+(other==="pickup"?"Embarque":"Destino")+" mantido: "+s[other]:"");
  }
  if(chosen.length===2&&chosen.every(x=>!x.place.options)&&chosen[0].place.address!==chosen[1].place.address){
    for(const {role,place} of chosen){s[role]=place.label;s.hint[role]=null;s.alternates[role]=null;}
    s.ask=null;s.publicOptions=null;
    return summary(s)+"\n\nTá certo assim?\n"+chosen.map(({role,place})=>"Google Maps ("+(role==="pickup"?"embarque":"destino")+"): "+place.source).join("\n");
  }
  const next=chosen.find(x=>x.place.options)??chosen[0];
  const {role,place,value}=next;
  const state={...s,hint:{...s.hint,[role]:value},alternates:{...s.alternates}};
  state[role]=null;
  const response=offerPublicPlace(state,role,place);
  if(response)Object.assign(s,state);
  return response;
}
module.exports={contextual,pickupPin,offerPublicPlace,preferGooglePlaces};
