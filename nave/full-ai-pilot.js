"use strict";

// Pilot is deliberately disconnected from the database, router and dispatch.
const endpoint="https://api.openai.com/v1/responses";
const expect={
  pickup:"Pra começar, me diga onde devo simular o embarque: Rodoviária, Poupatempo, Max Atacadista ou Prefeitura de Toledo?",
  pickupConfirmation:"Confirma esse embarque? Responda SIM ou CORRIGIR.",
  destination:"Agora me diga o destino: Rodoviária, Poupatempo, Max Atacadista ou Prefeitura de Toledo.",
  destinationConfirmation:"Confirma esse destino? Responda SIM ou CORRIGIR.",
  quote:"Quer simular o pedido? Diga CHAMAR MOTORISTA.",
  dispatch:"Diga CHEGOU pra avançar.",
  arrived:"Diga INICIAR CORRIDA pra simular o embarque e a saída.",
  underway:"Diga FINALIZAR pra encerrar a simulação.",
};
const stageFact={
  dispatch:"A busca e a aceitação do motorista foram simuladas.",
  arrived:"O motorista fictício chegou.",
  underway:"A viagem fictícia começou.",
};
const stagePrompt=step=>(stageFact[step]?stageFact[step]+"\n\n":"")+expect[step];
const places={
  terminal:"Rodoviária de Toledo, Rua Barão do Rio Branco, 2526, Centro, Toledo",
  service:"Poupatempo Paraná, Rua Barão do Rio Branco, 2451, Centro, Toledo",
  max:"Max Atacadista, Avenida Ministro Cirne Lima, 4022, Jardim Tocantins, Toledo",
  prefeitura:"Prefeitura de Toledo (Paço Municipal), Rua Raimundo Leonardi, 1586, Centro, Toledo",
};
function normalize(input) {
  return input.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().trim().replace(/[,.!?]/g," ").replace(/\s+/g," ").trim();
}
const dialogue={
  pickup:["De onde vamos sair na simulação? Pode escolher a Rodoviária, o Poupatempo, o Max Atacadista ou a Prefeitura.","Onde você quer embarcar no teste: Rodoviária, Poupatempo, Max Atacadista ou Prefeitura?"],
  pickupConfirmation:["É desse endereço que você quer sair?","Posso confirmar esse ponto de embarque?"],
  destination:["E pra onde vamos? No teste, pode ser a Rodoviária, o Poupatempo, o Max Atacadista ou a Prefeitura.","Qual é o destino da vez: Rodoviária, Poupatempo, Max Atacadista ou Prefeitura?"],
  destinationConfirmation:["É nesse endereço que você quer chegar?","Pode confirmar esse destino?"],
  quote:["Quer que eu simule a busca por um motorista?","Posso avançar para a chamada simulada do motorista?"],
  dispatch:["Quer ver como fica o aviso de chegada? Diga que o motorista chegou.","Quando estiver pronto, diga que o motorista chegou na simulação."],
  arrived:["Quer simular a saída? Diga que podemos iniciar a corrida.","Podemos simular o começo da viagem?"],
  underway:["Quando quiser simular a chegada ao destino, diga que podemos finalizar.","Quer encerrar a viagem simulada?"],
  ended:["Pronto, chegamos ao fim do teste.","Essa foi a última etapa da demonstração."],
};
const allowedWords=new Set(("oi ola nave bom boa dia tarde noite tudo bem e eu me a o um uma de do da em na no pra pro para por favor "
 +"pode queria quero preciso gostaria posso levar leva pegar pega sair vou ir vamos chegar vindo estou to embarcar embarque meu destino "
 +"final ate ali sao aqui certo local endereco ponto la esse essa ele motorista chegou corrida chamar chame chama pedir peca solicitar reserve "
 +"corrigir corrige arrumar mudar troca trocar nao confirmado confirmar confirmo esta ta isso mesmo sim fechado autorizado autoriza com certeza "
 +"poderia iniciar comece comecar comeco inicio inicie iniciar seguir segue prosseguir prossiga finaliza finalizar acabou termina terminar "
 +"encerrar encerra encerro cheguei pronto fim via perto depois antes mas sem outro outra qual quanto fica seguiram valor preco qual ok").split(" "));
const actionWords={
  pickupConfirmation:{YES:/\b(sim|confirmado|confirmar|confirmo|certo|isso mesmo|certeza|autorizado|autoriza|fechado|ok)\b/,NO:/\b(nao|corrigir|corrige|arrumar|mudar|troca|trocar|outro|outra)\b/},
  destinationConfirmation:{YES:/\b(sim|confirmado|confirmar|confirmo|certo|isso mesmo|certeza|autorizado|autoriza|fechado|ok)\b/,NO:/\b(nao|corrigir|corrige|arrumar|mudar|troca|trocar|outro|outra)\b/},
  quote:{CONTINUE:/\b(chamar|chame|chama|pedir|peca|solicitar|reserve|seguir|prossiga|prosseguir|confirmo|sim)\b/},
  dispatch:{CONTINUE:/\b(chegou|cheguei)\b/},
  arrived:{CONTINUE:/\b(iniciar|inicie|comece|comecar|embarque|embarcar|inicio)\b/},
  underway:{CONTINUE:/\b(finaliza|finalizar|acabou|termina|terminar|encerrar|encerra|cheguei|fim)\b/},
};
const question=/^(?:qual|quanto|onde|sera|quando|como)\b/;
function requestFor(stage, raw, session) {
  const s=normalize(raw);
  const slots=[];
  const content=s.replace(/\b(rodoviaria|terminal rodoviario(?: alcido leonardi)?|poupa ?tempo|max atacadista|max|prefeitura(?: municipal)?|paco municipal)(?: (?:em |de )?toledo)?\b/g,(match,alias)=>{
    const slot=alias.startsWith("poupa")?"P2":alias.startsWith("max")?"P3":/^(?:prefeitura|paco)/.test(alias)?"P4":"P1";
    slots.push(slot);return slot;
  });
  if(!content||content.split(" ").some(w=>w!=="P1"&&w!=="P2"&&w!=="P3"&&w!=="P4"&&!allowedWords.has(w)))return null;
  const intents={CLARIFY:stage};
  const negated=/\b(nao|sem|mas|depois|antes|via|perto)\b/.test(s);
  if(stage==="pickup"||stage==="destination"){
    const place={P1:"terminal",P2:"service",P3:"max",P4:"prefeitura"}[slots[0]];
    if(!negated && slots.length===1 && !question.test(s) && (session[stage==="destination"?"pickup":"destination"]!==place))
      intents[slots[0]]=stage+"Confirmation";
  } else if(stage==="pickupConfirmation"||stage==="destinationConfirmation"){
    if(actionWords[stage].NO.test(s))intents.NO=stage.slice(0,-12);
    if(!negated&&!slots.length&&!question.test(s)&&actionWords[stage].YES.test(s))intents.YES=afterConfirmation(stage,session);
  } else if(!negated&&!slots.length&&!question.test(s)&&actionWords[stage]?.CONTINUE?.test(s)){
    intents.CONTINUE={quote:"dispatch",dispatch:"arrived",arrived:"underway",underway:"ended"}[stage];
  }
  return {stage,sentence:content,responseOptions:Object.fromEntries(Object.entries(intents).map(([intent,target])=>[intent,dialogue[target]])),intents};
}
function findPlace(text) {
  const s=normalize(text);
  const m=s.match(/^(?:(?:oi |nave )?(?:(?:eu )?(?:quero|queria|preciso) ir |vou |vou sair |me pega |pode me pegar |estou |to |quero embarcar |embarque |destino |quero |vai |me leva (?:ate )?))?(?:(?:da|do|na|no|pra|pro|para|a|ao|ate|pela|pelo) )?(?:(?:a|o) )?(rodoviaria|terminal rodoviario(?: alcido leonardi)?|poupa ?tempo|max atacadista|max|prefeitura(?: municipal)?|paco municipal)(?: (?:em |de )?toledo)?$/);
  return !m?null:m[1].startsWith("poupa")?"service":m[1].startsWith("max")?"max":/^(?:prefeitura|paco)/.test(m[1])?"prefeitura":"terminal";
}
const yes=new Set(["sim","isso","isso mesmo","confirmo","confirmar","pode","pode confirmar","esta certo","ta certo","certinho","correto","positivo"]);
const no=new Set(["nao","nao e esse","nao e essa","corrigir","trocar","outro","outro endereco","ta errado","esta errado"]);
function afterConfirmation(step,session){
  if(step==="pickupConfirmation") return session.destinationConfirmed?"quote":"destination";
  return session.pickupConfirmed?"quote":"pickup";
}
function next(session, value) {
  const text=normalize(value);
  const step=session.step;
  if(step==="pickup"||step==="destination"){
    const id=findPlace(value);
    if(!id)return null;
    if(id===session[step==="destination"?"pickup":"destination"])return {event:"same_place",body:"Para esta simulação, embarque e destino precisam ser diferentes. "+expect[step],advance:false};
    session[step]=id;
    session.step=step+"Confirmation";
    return {event:session.step,body:(step==="pickup"?"Embarque: ":"Destino: ")+places[id]+"\n\n"+expect[session.step]};
  }
  if(step==="pickupConfirmation"||step==="destinationConfirmation"){
    if(no.has(text)){
      session.step=step==="pickupConfirmation"?"pickup":"destination";
      session[session.step]=undefined;
      session[session.step+"Confirmed"]=false;
      return {event:"correct_address",body:expect[session.step]};
    }
    if(!yes.has(text))return null;
    session[step==="pickupConfirmation"?"pickupConfirmed":"destinationConfirmed"]=true;
    session.step=afterConfirmation(step,session);
    if(session.step!=="quote")return {event:"point_confirmed",body:expect[session.step]};
    return {event:"sample_quote",body:"Embarque: "+places[session.pickup]+"\nDestino: "+places[session.destination]+"\n\nPreço fictício para demonstração: *R$ 14,00*. Não foi calculada uma tarifa real. "+expect.quote};
  }
  const valid={
    quote:/^(?:chamar (?:(?:um|o) )?motorista|pode chamar(?: (?:(?:um|o) )?motorista)?|pedir corrida|seguir|aceito|confirmo|sim)$/,
    dispatch:/^(?:chegou|motorista chegou|o motorista chegou|simular chegada)$/,
    arrived:/^(?:iniciar(?: corrida)?|inicie (?:a )?corrida|pode iniciar(?: a corrida)?|simular embarque|embarquei)$/,
    underway:/^(?:finalizar(?: corrida)?|encerrar corrida|cheguei|cheguei no destino|finaliza(?: a corrida)?)$/,
  };
  if(!valid[step]?.test(text))return null;
  if(step==="quote"){session.step="dispatch";return {event:"mock_dispatch",body:stagePrompt("dispatch")};}
  if(step==="dispatch"){session.step="arrived";return {event:"mock_arrival",body:stagePrompt("arrived")};}
  if(step==="arrived"){session.step="underway";return {event:"mock_start",body:stagePrompt("underway")};}
  session.step="ended";
  return {event:"mock_finish",body:"Simulação concluída. Nenhuma corrida foi solicitada, nenhum motorista foi acionado e nada foi cobrado."};
}
function turnFrom(response, request) {
  if(response?.status!=="completed"||!Array.isArray(response.output))return null;
  const blocks=response.output.filter(x=>x.type==="message"&&x.role==="assistant").flatMap(x=>x.content??[]);
  if(blocks.length!==1||blocks[0].type!=="output_text"||typeof blocks[0].text!=="string"||blocks[0].text.length>220)return null;
  try {
    const obj=JSON.parse(blocks[0].text);
    return obj&&Object.keys(obj).length===2&&Object.hasOwn(request.responseOptions,obj.intent)
      &&request.responseOptions[obj.intent].includes(obj.response)?obj:null;
  } catch (_) {return null;}
}
const canonical={P1:"rodoviaria",P2:"poupatempo",P3:"max atacadista",P4:"prefeitura",YES:"sim",NO:"corrigir"};
const continuation={quote:"chamar motorista",dispatch:"chegou",arrived:"iniciar corrida",underway:"finalizar"};
function copyPrompt(body,step,response){
  if(!response)return body;
  const prompt=expect[step];
  const controls={
    pickupConfirmation:"Responda SIM ou CORRIGIR.",destinationConfirmation:"Responda SIM ou CORRIGIR.",
    quote:"Diga CHAMAR MOTORISTA.",dispatch:"Diga CHEGOU.",arrived:"Diga INICIAR CORRIDA.",underway:"Diga FINALIZAR.",
  }[step];
  const spoken=response+(controls?" "+controls:"");
  return prompt&&body.endsWith(prompt)?body.slice(0,-prompt.length)+spoken:body+"\n\n"+spoken;
}
function greetingFor(text) {
  const pattern=/^(?:(?:oi|ola)(?: nave)?(?: (?:bom dia|boa tarde|boa noite))?|(?:bom dia|boa tarde|boa noite))(?: nave)?(?: (?:tudo bem|tudo bom|como vai|como voce esta|beleza))?$/;
  if(!pattern.test(text))return "";
  const part=text.match(/\b(bom dia|boa tarde|boa noite)\b/)?.[1];
  return ({ "bom dia":"Bom dia!", "boa tarde":"Boa tarde!", "boa noite":"Boa noite!" }[part]||"Olá!");
}
function resumePrompt(session) {
  const step=session.step;
  if(step==="pickupConfirmation"&&session.pickup)return "Embarque: "+places[session.pickup]+"\n\n"+expect[step];
  if(step==="destinationConfirmation"&&session.destination)return "Destino: "+places[session.destination]+"\n\n"+expect[step];
  if(step==="quote")return "Preço fictício para demonstração: *R$ 14,00*. "+expect[step];
  return stagePrompt(step);
}
function aiPilotConfigured(env,at=Date.now()) {
  return env.NAVE_FULL_AI_TEST==="true" && /^[1-9]\d{7,14}$/.test(String(env.NAVE_AI_TEST_WA_ID??""))
    && Boolean(env.OPENAI_API_KEY) && Date.parse(env.NAVE_AI_TEST_EXPIRES_AT??"")>at;
}
function createFullAiPilot({env=process.env,fetcher=globalThis.fetch,now=Date.now,logger=console,timeoutMs=3500,schedule=setTimeout}={}) {
  const sender=String(env.NAVE_AI_TEST_WA_ID??"");
  const enabled=env.NAVE_FULL_AI_TEST==="true"&&/^[1-9]\d{7,14}$/.test(sender);
  const maxConfigured=Number(env.NAVE_AI_TEST_MAX_CALLS??12);
  const max=Number.isInteger(maxConfigured)&&maxConfigured>=9&&maxConfigured<=15?maxConfigured:12;
  const duration=25*60*1000;
  const previewModule=env.NAVE_AI_CONTEXTUAL_PREVIEW==="true"?require("./contextual-preview"):null;
  const preview=previewModule?.contextual;
  const natural=preview&&env.NAVE_AI_CONTEXTUAL_MODEL==="true"?require("./natural-turn"):null;
  const brandFlow=preview&&env.NAVE_AI_CONTEXTUAL_PIX_DEMO==="true";
  const googleFirst=env.NAVE_GOOGLE_PLACES_FIRST==="true";
  const googleAutocomplete=env.NAVE_GOOGLE_PLACES_AUTOCOMPLETE==="true";
  const online=preview&&env.NAVE_GOOGLE_PLACES_API_KEY?require("./public-place-search").publicPlaceSearch({enableGeocoding:env.NAVE_GOOGLE_PREVIEW_GEOCODING==="true",key:env.NAVE_GOOGLE_PLACES_API_KEY,fetcher,now,logger,limit:googleFirst?8:2}):null;
  let previous=null;
  let session=null,queue=Promise.resolve(),calls=0,released=false;
  const seen=new Map();
  let fixedDeadline=null;
  const sessionEndsAt=Date.parse(env.NAVE_AI_TEST_EXPIRES_AT??"");
  const phrase=async (request)=>{
    if(!env.OPENAI_API_KEY||calls>=max || now()>=fixedDeadline) return null;
    calls++;
    try {
      const resp=await fetcher(endpoint,{
        method:"POST",redirect:"error",signal:AbortSignal.timeout(timeoutMs),
        headers:{Authorization:"Bearer "+env.OPENAI_API_KEY,"Content-Type":"application/json"},
        body:JSON.stringify({model:"gpt-6-luna",store:false,max_output_tokens:160,reasoning:{effort:"none"},input:[
          {role:"system",content:"Você é a voz do teste NAVE. Leia o estado e o texto em português reduzido a palavras públicas: P1, P2, P3 e P4 representam lugares públicos. Escolha a intenção autorizada que a frase expressa ou CLARIFY se não estiver clara. Retorne em response uma das falas oferecidas para a intenção escolhida. Não devolva texto inventado. Preços, endereços e estado real não estão disponíveis."},
          {role:"user",content:JSON.stringify({stage:request.stage,sentence:request.sentence,responseOptions:request.responseOptions})},
        ],text:{format:{type:"json_schema",name:"nave_pilot_turn",strict:true,schema:{
          type:"object",properties:{intent:{type:"string",enum:Object.keys(request.responseOptions)},response:{type:"string"}},
          required:["intent","response"],additionalProperties:false,
        }}}}),
      });
      if(!resp.ok){
        logger.warn("NAVE AI pilot provider status: "+([400,401,403,408,429,500,502,503,504].includes(resp.status)?resp.status:"other"));
        return null;
      }
      const turn=turnFrom(await resp.json(),request);
      if(turn)logger.info?.("NAVE AI pilot model reply accepted");
      else logger.warn("NAVE AI pilot model reply rejected");
      return turn;
    } catch (_) {
      logger.warn("NAVE AI pilot provider unavailable");
      return null;
    }
  };
  async function talk(raw, context){
    if(!natural||!raw||calls>=max||now()>=fixedDeadline)return null;
    const sentence=natural.safeTurn(raw);
    if(!sentence||!sentence.replace(/XX|\W/g,""))return null;
    calls++;
    try{
      const resp=await fetcher(endpoint,{
        method:"POST",redirect:"error",signal:AbortSignal.timeout(timeoutMs),
        headers:{Authorization:"Bearer "+env.OPENAI_API_KEY,"Content-Type":"application/json"},
        body:JSON.stringify(natural.turnInput(context.phase,sentence,Boolean(context.pickup),Boolean(context.destination),previous))
      });
      const turn=resp.ok?natural.validateTurn(await resp.json()):null;
      previous=sentence;
      if(turn)logger.info?.("NAVE contextual pilot model reply accepted");
      else logger.warn("NAVE contextual pilot model reply unavailable");
      return turn?{...turn,sentence}:null;
    }catch{logger.warn("NAVE contextual pilot model reply unavailable");return null;}
  }
  const label=(body,model=false)=>"*SIMULAÇÃO NAVE*"+(model?" · IA":" · resposta local")+"\n"+body;
  async function classify(message) {
    const raw=message.type==="text"&&typeof message.text?.body==="string"?message.text.body:"";
    const small=raw.length<=200?normalize(raw):"";
    const start=small==="teste ia";
    if(released&&(preview||!start))return null;
    if(preview){
      if(!Number.isFinite(sessionEndsAt)||now()>=sessionEndsAt)return null;
      if(!env.OPENAI_API_KEY)return null;
      if(session?.phase==="ended"&&small==="cotar"){released=true;return null;}
      const first=!session;
      if(!session){fixedDeadline=Math.min(now()+duration,sessionEndsAt);session={phase:"intake",hint:{},rideId:1,brandFlow};}
      if(now()>=fixedDeadline)return null;
      const valid=raw.length>0&&raw.length<=240&&!/[<>]/.test(raw);
      const spoken=valid?await talk(raw,session):null;
      if(now()>=fixedDeadline)return null;
      let draft={...session,lookupInputs:{},hint:{...session.hint},alternates:{...session.alternates}};
      let text=message.type==="location"?previewModule.pickupPin(draft,message.location):valid?preview(draft,raw):"Em qual endereço você está? Se for mais fácil, manda sua localização.";
      const untouched=draft.phase===session.phase&&draft.pickup===session.pickup&&draft.destination===session.destination&&draft.publicOptions===session.publicOptions;
      const safe=!/[?]/.test(raw)&&!/\b(?:nao|talvez|sera|se|mas)\b/.test(normalize(raw));
      if(spoken&&untouched&&safe){
        const code=k=>spoken.sentence.split(/\s+/).some(w=>w.replace(/[?!,]/g,"")===spoken[k])?natural.names[spoken[k]]:null;
        const from=code("pickup"),to=code("destination");
        const m=normalize(raw);
        let normalized=null;
        if(["intake","quote"].includes(session.phase)&&(from||to)&&!/(?:\d|\b(?:rua|avenida|travessa|alameda)\b)/.test(m))
          normalized=from&&to?"Embarque: "+from+"; Destino: "+to:from?"Embarque: "+from:"Destino: "+to;
        else if(session.phase==="intake"&&session.pickup&&session.destination&&spoken.action==="confirm"&&/\b(?:certo|correto|confirmo|isso|sim|perfeito|exatamente|fechou|fechado|joia)\b/.test(m))normalized="confirmo";
        else if(session.phase==="quote"&&spoken.action==="request_driver"&&/\b(?:chama|chame|chamar|manda|mandar|pode|solicita)\b/.test(m))normalized="pode chamar";
        else if(["intake","quote"].includes(session.phase)&&spoken.action==="edit_pickup"&&/\b(?:corrige|corrigir|muda|troca|ajusta)\b/.test(m))normalized="corrigir embarque";
        else if(["intake","quote"].includes(session.phase)&&spoken.action==="edit_destination"&&/\b(?:corrige|corrigir|muda|troca|ajusta)\b/.test(m))normalized="corrigir destino";
        if(normalized){draft={...session,lookupInputs:{},hint:{...session.hint},alternates:{...session.alternates}};text=preview(draft,normalized);}
      }
      if(online&&valid&&draft.phase==="intake"&&googleFirst){
        const hits=[];
        for(const [role,{value,allowName}] of Object.entries(draft.lookupInputs)){
          const place=await online(value,fixedDeadline,{address:true,allowName,complete:googleAutocomplete});
          if(now()>=fixedDeadline)return null;
          if(place)hits.push({role,place,value});
        }
        text=previewModule.preferGooglePlaces(draft,hits)??text;
      }else if(online&&valid&&draft.phase==="intake"){
        const role=draft.ask;
        if(role&&!draft[role]&&draft.hint[role]&&!draft.alternates?.[role]&&draft.hint[role]!==session.hint[role]){
          const place=await online(draft.hint[role],fixedDeadline);
          if(now()>=fixedDeadline)return null;
          if(place)text=previewModule.offerPublicPlace(draft,role,place)??text;
        }
      }
      session=draft;
      const ack=spoken&&natural.safeAck(spoken.ack);
      const greeted=/^(?:oi|ol[aá]|bom dia|boa tarde|boa noite)\b/i.test(raw.trim());
      if(ack&&(greeted||!/^(?:oi|ol[aá]|bom dia|boa tarde|boa noite)\b/i.test(ack))&&!/^(?:Olá|Bom dia|Boa tarde|Boa noite)!/i.test(text)&&!["mock_arrival","arrived","ongoing","ended"].includes(session.phase))text=ack+" "+text;
      else if(ack&&/^(?:Olá|Bom dia|Boa tarde|Boa noite)!/i.test(ack)&&/^(?:Olá|Bom dia|Boa tarde|Boa noite)!/i.test(text))
        text=text.replace(/^(?:Olá|Bom dia|Boa tarde|Boa noite)!/i,ack);
      return ((first?"*Prévia privada · sem cobrança e sem motorista real*\n\n":"")+text);
    }
    const valid=raw.length>0&&raw.length<=200&&/^[\p{L}\s,.;!?]+$/u.test(raw);
    const stop=/^(?:(?:quero |pode |preciso )?cancelar(?: (?:a corrida|o pedido|a simulacao|o teste))?|sair(?: do)? teste|encerrar(?: o)? teste|parar)$/.test(small);
    const greeting=greetingFor(small);
    let intro="";
    if(!session){
      if(stop)return null;
      if(!Number.isFinite(sessionEndsAt)||now()>=sessionEndsAt)return start?label("O horário autorizado pra este teste terminou ou não foi configurado."):null;
      if(!env.OPENAI_API_KEY)return start?label("A chave da API não está configurada. Nenhuma IA foi acionada."):null;
      fixedDeadline=Math.min(now()+duration,sessionEndsAt);
      const pickupLead=/^(?:(?:oi|ola|nave) )?(?:me pega|pode me pegar|quero embarcar|embarque|estou|to|vou sair)\b/.test(small);
      session={step:start||pickupLead?"pickup":"destination"};
      intro="É uma simulação: não chama motorista nem cobra nada. Use só lugares públicos, sem endereço residencial, telefone ou pino.\n\n";
      if(start||/^(?:cotar|corrida|quero uma corrida)$/.test(small)){
        const step=session.step;
        const model=await phrase({stage:step,sentence:"inicio a demonstracao",responseOptions:{CLARIFY:dialogue[step]}});
        return label(intro+copyPrompt(expect[step],step,model?.response),Boolean(model));
      }
    }
    if(now()>=fixedDeadline&&session.step!=="ended")session.step="expired";
    if(stop){
      session.step="ended";
      return label("Teste encerrado. Nada foi solicitado nem cobrado. COTAR volta ao bot normal.");
    }
    if(session.step==="ended"||session.step==="expired"){
      if(small==="cotar"){released=true;return null;}
      return label("A sessão de teste já terminou. Nenhuma corrida foi solicitada. COTAR volta ao bot normal.");
    }
    if(greeting){
      const step=session.step;
      const model=await phrase({stage:step,sentence:"saudacao",responseOptions:{CLARIFY:dialogue[step]}});
      return label(greeting+" "+intro+copyPrompt(resumePrompt(session),step,model?.response),Boolean(model));
    }
    if(start)return label("Este teste já está aberto. "+expect[session.step]);
    if(!valid)return label(intro+"Por segurança, use apenas texto com os lugares públicos da demonstração. "+expect[session.step]);
    const step=session.step;
    const localDraft={...session};
    const local=next(localDraft,raw);
    const request=requestFor(step,raw,session);
    if(request){
      const model=await phrase(request);
      if(model?.intent==="CLARIFY"&&!local)return label(intro+"Não avancei no teste. "+model.response,true);
      const intentText=model?.intent==="CONTINUE"?continuation[step]:canonical[model?.intent];
      if(intentText){
        const modelDraft={...session};
        const current=next(modelDraft,intentText);
        // Exact local commands are authoritative. The model may word that
        // transition but cannot veto it or swap a known point or action.
        const agrees=!local||["step","pickup","destination","pickupConfirmed","destinationConfirmed"]
          .every(key=>modelDraft[key]===localDraft[key]);
        if(current&&request.intents[model.intent]===modelDraft.step&&agrees){
          session=modelDraft;
          return label(intro+copyPrompt(current.body,session.step,model.response),true);
        }
      }
    }
    if(local)session=localDraft;
    return label(intro+(local?.body||"Não avancei no teste. "+expect[session.step]));

  }
  function scheduleArrival(send, expected){
    if(!natural||env.NAVE_AI_CONTEXTUAL_AUTO_ARRIVAL!=="true")return;
    const timer=schedule(()=>{
      const work=queue.then(async()=>{
        if(session?.rideId!==expected.rideId||session.phase!=="mock_arrival"||now()>=fixedDeadline)return;
        const arrived=preview(session,"Rafael chegou");
        await send(arrived);
      });
      queue=work.catch(()=>logger.warn("NAVE contextual arrival message unavailable"));
    },8000);
    timer?.unref?.();
  }
  const demoPix="*Pix da NAVE · R$ 14,00*\nChave fictícia: NAVE-DEMO-SEM-VALOR\nNão faça nenhum pagamento.";
  async function deliver(entry,send){
    while(entry.next<entry.messages.length){await send(entry.messages[entry.next]);entry.next++;}
    if(entry.arrival&&!entry.scheduled){entry.scheduled=true;scheduleArrival(send,entry.arrival);}
  }
  return function handle(from,message,send) {
    if(!enabled||from!== "+"+sender||typeof message.id!=="string"||message.id.length>200)return Promise.resolve(false);
    const work=queue.then(async()=>{
      const old=seen.get(message.id);
      if(old){await deliver(old,send);return true;}
      const before=session?.phase;
      const reply=await classify(message);
      if(reply===null)return false;
      if(seen.size>=256){session={step:"ended",phase:"ended"};return true;}
      const dispatch=before!=="mock_arrival"&&session?.phase==="mock_arrival";
      const entry={messages:dispatch&&brandFlow?[reply,demoPix]:[reply],next:0,arrival:dispatch?session:null,scheduled:false};
      seen.set(message.id,entry);
      await deliver(entry,send);
      return true;
    });
    queue=work.catch(()=>null);
    return work;
  };
}
module.exports={createFullAiPilot,aiPilotConfigured};
