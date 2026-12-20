"use strict";
const {catalog}=require("./local-address");
const fold=s=>s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim();
const clean=s=>s.trim().replace(/^[\s,:;.!?]+|[\s,:;.!?]+$/g,"").replace(/^(?:a|o)\s+/i,"");
const publicPoints=[
 [/^(?:a )?(?:rodoviária|rodoviaria)(?: de toledo)?$/i,"Rodoviária de Toledo, Rua Barão do Rio Branco, 2526, Centro, Toledo"],
 [/^(?:o )?poupa\s?tempo(?: paraná)?$/i,"Poupatempo Paraná, Rua Barão do Rio Branco, 2451, Centro, Toledo"],
 [/^max(?: atacadista)?$/i,"Max Atacadista, Avenida Ministro Cirne Lima, 4022, Jardim Tocantins, Toledo"],
 [/^(?:a )?prefeitura(?: de toledo)?$/i,"Prefeitura de Toledo, Rua Raimundo Leonardi, 1586, Centro, Toledo"],
];
function point(input){
  const q=clean(input);
  const known=publicPoints.find(([a])=>a.test(q));
  if(known)return {label:known[1]};
  if(!q||q.length>120||!/^[\p{L}\d\s.,º°'-]+$/u.test(q)||!/^(?:rua|r\.|avenida|av\.|travessa|alameda)\s+/i.test(q))return {};
  const result=catalog.search(q);
  if(result.kind==="point"&&result.point?.num&&result.point?.label)return {label:result.point.label};
  if(result.kind==="streets"){
    const names=[...new Set(result.options.map(r=>r.name))].slice(0,3);
    if(names.length===1&&!/\d/.test(q))return {detail:"Encontrei "+names[0]+". Qual é o número?"};
    if(names.length)return {detail:"Encontrei "+names.join(" ou ")+". Pode confirmar o nome da rua e o número?"};
  }
  return {detail:"Não achei esse número com segurança. Me passa o bairro ou um ponto de referência?"};
}
const lead=/^(?:nave[,!\s]+)?(?:(?:quero|queria|preciso) ir\s+|(?:me leva|vou)\s+)?(?:pra|pro|para|até)\s+/iu;
const origin=/^(?:(?:me pega|pode me pegar|estou|tô|to)\s+(?:na|no|em)|embarque\s*:|saindo\s+(?:da|do|de))\s*/iu;
function summary(s){
  return "Embarque: "+s.pickup+"\nDestino: "+s.destination;
}
function write(s, updates, hello=""){
  let issue="";
  for(const [key,value] of Object.entries(updates)){
    const found=point(value);
    s[key]=found.label??null;
    s.hint[key]=found.label?null:value;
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
  s.ask=!s.pickup?"pickup":"destination";
  if(issue)return hello+issue+(s.pickup?"\nEmbarque mantido: "+s.pickup:s.destination?"\nDestino mantido: "+s.destination:"");
  if(s.pickup)return hello+"Te pego em "+s.pickup+". Pra onde vamos?";
  if(s.destination)return hello+"Beleza, vamos pra "+s.destination+". Onde te pego?";
  return hello+"Onde te pego e pra onde vamos? Pode mandar os dois juntos.";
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
  if(!body||/^(?:tudo bem|tudo bom|como vai|teste ia|cotar|quero uma corrida)$/.test(t)){
    if(s.phase==="quote")return hi+"A corrida simulada ficou em *R$ 14,00*. Quer simular a chamada do motorista?";
    return write(s,{},hi);
  }
  if(/^(?:nao|sem|talvez|e se|sera que)\b/.test(t))return (s.pickup&&s.destination?hi+summary(s)+"\n\nQual dos dois você quer corrigir?":write(s,{},hi));
  const directional=body.match(/^(?:me pega|pode me pegar)\s+(?:na|no|em)\s+(.+?)\s+e\s+(?:me leva|me leve|vamos)\s+(?:pra|pro|para|a|ao|até)\s+(.+)$/iu);
  const mixed=body.match(/^(?:(?:t[oô]|estou|me pega)\s+(?:na|no|em))\s+(.+?)\s*(?:,|;|\s+e\s+|\s+mas\s+)\s*(?:(?:quero|queria|preciso) ir|(?:troca|muda) o destino)\s+(?:pra|pro|para|a|ao|até)\s+(.+)$/iu);
  const reverse=body.match(/^(?:quero|queria|preciso) ir\s+(?:pra|pro|para|a|ao|até)\s+(.+?),?\s+saindo\s+(?:da|do|de)\s+(.+)$/iu);
  const pair=directional??mixed??(reverse?[null,reverse[2],reverse[1]]:null)??body.match(/^(?:(?:quero|queria|preciso) (?:ir|sair)\s+|(?:vou|saindo)\s+)?(?:da|do|de)\s+(.+?)\s+(?:pra|pro|para|até|ate)\s+(.+)$/iu)
    ??body.match(/^embarque\s*:\s*(.+?)\s*[,;\n]?\s+destino\s*:\s*(.+)$/isu);
  if(pair&&!/\b(?:nao quero|acho que|talvez)\b/.test(t)){s.phase="intake";return write(s,{pickup:pair[1],destination:pair[2]},hi);}
  const edit=body.match(/^(?:na verdade[,\s]+)?(?:corrig(?:e|ir|indo)|troca(?:r)?|muda(?:r)?)\s+(?:s[oó]\s+)?(?:o\s+)?(embarque|origem|destino)(?:\s*(?::|para|pra|é)\s*(.*))?$/iu);
  if(edit){
    const key=edit[1].toLowerCase()==="destino"?"destination":"pickup";
    s.phase="intake";
    if(edit[2])return write(s,{[key]:edit[2]},hi);
    s[key]=null;s.hint[key]=null;s.ask=key;
    return hi+(key==="pickup"?"Onde te pego então?":"Qual é o destino certo?")+" Mantive "+(key==="pickup"?(s.destination?"o destino.":"o restante."):(s.pickup?"o embarque.":"o restante."));
  }
  if(/^(?:(?:na verdade)[,\s]+)?(?:troca(?:r)?|muda(?:r)?|corrige|corrigir)\b/.test(t))return hi+"Você quer mudar o embarque ou o destino?";
  const changed=body.match(/^na verdade[,:\s]+(.+)$/iu)?.[1]??body;
  if(origin.test(changed)){s.phase="intake";return write(s,{pickup:changed.replace(origin,"")},hi);}
  if(lead.test(changed)||/^destino\s*:/iu.test(changed)){s.phase="intake";return write(s,{destination:changed.replace(lead,"").replace(/^destino\s*:\s*/iu,"")},hi);}
  if(s.phase==="quote"){
    if(/^(?:pode chamar(?: (?:um|o) motorista)?|cham(?:a|e|ar)(?: (?:um|o) motorista)?|sim(?: pode chamar)?|manda vir|quero(?: simular)?|vamos nessa)$/.test(t)&&!body.includes("?")){
      s.phase="mock_arrival";return hi+"Rafael aceitou sua corrida e está a caminho. Ele é o motorista fictício da simulação.";
    }
    return hi+"A corrida simulada ficou em *R$ 14,00*. Quer que eu simule a chamada do motorista?";
  }
  if(s.pickup&&s.destination){
    if(/^(?:sim|isso(?: mesmo)?|confir(?:mo|mado)|(?:ta|esta) (?:certo|certinho)|pode(?: confirmar)?|certinho|perfeito|fechado)(?:[,\s]+(?:pode confirmar|isso mesmo|ta certo|certinho))?$/.test(t)&&!body.includes("?")){
      s.phase="quote";return hi+"Fechado! A corrida simulada ficou em *R$ 14,00*. Quer que eu chame um motorista fictício?";
    }
    return hi+summary(s)+"\n\nEstá certo ou quer corrigir o embarque ou o destino?";
  }
  if(s.ask&&/^\d{1,6}[a-z]?$/i.test(body)&&s.hint[s.ask])return write(s,{[s.ask]:s.hint[s.ask]+" "+body},hi);
  if(/^(?:quanto|qual|como|onde)\b/.test(t)||body.includes("?"))return write(s,{},hi);
  if(/^\p{L}/u.test(body))return write(s,{[s.ask??"destination"]:body},hi);
  return write(s,{},hi);
}
module.exports={contextual};
