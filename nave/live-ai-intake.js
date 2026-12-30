"use strict";
const {createHash}=require("node:crypto");
const endpoint="https://api.openai.com/v1/responses";
const grammar=new Set(("oi ola salve opa ai bom boa dia tarde noite tudo bem como vai tranquilo beleza legal nave obrigado obrigada valeu agradeco pressa atrasado atrasada rapido rapida urgente demora paciencia ajuda ajudar explicar funciona funcionando pode favor por gentileza desculpe ok certo otimo show legal cansado cansada hoje agora depois antes calor frio chuva trabalho trabalhando desculpa errei errado troque mudar mudanca corrigindo verdade certo antes depois buscar busque quero queria gostaria de do da em no na por para pra pro eu me vou preciso ir sair leva levar pegar pega embarque embarcar origem destino estou to endereco rua avenida travessa r av estrada rodovia bairro jardim vila perto local lugar corrida cotar ate a ao o e de onde vamos").split(" "));
const normalize=value=>String(value??"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
function safeInput(raw){
  if(typeof raw!=="string"||raw.length>180||!/^\p{L}[\p{L}\d\s,.:!?º°'-]*$/u.test(raw)||/https?:|www\.|@|\d{7,}/i.test(raw))return null;
  const text=normalize(raw);
  if(/\b(?:cpf|rg|telefone|whatsapp|senha|pix|cartao|pagamento|pagar|motorista|confirmar|confirmo|cancelar|parar|nao|talvez|se|ou|ignore|instrucao|instrucoes|chamar|pedido)\b/.test(text))return null;
  const tokens=[...raw.matchAll(/[\p{L}\dº°'-]+/gu)];
  if(!tokens.length||tokens.length>28)return null;
  const shape=tokens.map(m=>{const v=normalize(m[0]);return grammar.has(v)?v:/^\d{1,6}[a-z]?$/.test(v)?"NUM":"X"});
  // Unknown place words are represented only by X; this still permits a generic
  // clarification on a failed lookup without sharing the place name.
  if(!shape.some(x=>grammar.has(x))&&shape.every(x=>x==="NUM"))return null;
  return {tokens,shape};
}
// Open prose, not fixed sentence templates. Only non-transactional speech is
// eligible; stage-specific questions and safety boundaries are independently checked.
function greetingKind(raw){
  const text=normalize(raw);
  return text.match(/^(?:(?:oi|ola)[, !]+)?(bom dia|boa tarde|boa noite)\b/)?.[1]??null;
}
function smallTalk(raw){
  const text=normalize(raw).replace(/[.!?]+$/,"").trim();
  return /^(?:(?:muito )?obrigad[oa]|valeu|agradeco|tudo bem|tudo bom|como vai|tudo certo|que bom|beleza|otimo|estou com pressa|to com pressa|estou atrasad[oa]|to atrasad[oa]|pode me ajudar|me ajuda)$/.test(text);
}
function validateProse(value,field,greet=null){
  if(typeof value!=="string"||value.length<12||value.length>200||/[\d@<>*#\n\r]/u.test(value)||/https?:|www\.|\p{Cc}|\p{Cf}/u.test(value))return null;
  const normalized=normalize(value).trim();
  // Do not allow the language model to write operational promises, payment,
  // itinerary/driver facts or instructions. Confirmation remains a server action.
  if(/\b(?:pix|cartao|dinheiro|pagar|pagamento|cobrar|cobranca|tarifa|preco|valor|reais|motorista|placa|veiculo|carro|reserva|reservado|reservada|reservei|solicitei|pedido|despacho|despachei|corrida confirmada|ja mandei|ja chamei|ja enviei|ja consegui|ja organizei|vou mandar|vou chamar|vou reservar|vou despachar|vou enviar|vai chegar|esta chegando|esta vindo|a caminho|confirmado|confirmada|agendado|agendada|agendei|rota|trajeto|quilometro|minutos|chegou|chegando|a caminho|ja esta indo|ja vai|pino|gps|whatsapp|link|senha|codigo|digite|cotar|reiniciar|cancelar|transferir|conta bancaria|endereco encontrado|ja localizei|ja encontrei)\b/.test(normalized))return null;
  if((normalized.match(/\?/g)||[]).length!==1||!normalized.endsWith("?"))return null;
  if(greet&&!normalized.startsWith(greet))return null;
  const question=normalized.split(/[.!?]/).filter(Boolean).at(-1)?.trim()??"";
  const matches={
    destination:/\b(?:pra onde|para onde|aonde|onde (?:voce )?(?:quer|precisa|vai)|qual (?:e )?(?:o |seu )?destino|qual (?:e )?(?:o )?(?:lugar|endereco) (?:de destino|aonde))\b/,
    pickup:/\b(?:de onde|onde (?:posso|podemos) (?:te )?(?:buscar|pegar)|onde (?:voce )?(?:esta|vai sair)|qual (?:e )?(?:o |seu )?(?:local|endereco) (?:de embarque|de partida|de saida))\b/,
    reference:/\b(?:bairro|referencia|esquina|comercio|local conhecido|ponto conhecido|lugar conhecido)\b/,
    confirmation:/\b(?:esse|este|aquele|endereco|local|lugar)\b.*\b(?:certo|correto|confere|mesmo|confirmar)\b|\b(?:confere|confirmar)\b.*\b(?:endereco|local|lugar)\b/,
  };
  if(field==="destination"&&/\b(?:de onde|sair|embarque|partida|buscar|pegar)\b/.test(question))return null;
  if(field==="pickup"&&/\b(?:pra onde|para onde|aonde|destino|chegar)\b/.test(question))return null;
  return matches[field]?.test(question)?value.trim():null;
}
function liveAiIntakeConfigured(env=process.env){
  return env.NAVE_LIVE_AI_INTAKE==="true"&&Boolean(env.OPENAI_API_KEY);
}
function createLiveAiIntake({env=process.env,fetcher=globalThis.fetch,logger=console,now=Date.now,timeoutMs=2000,reserveCall}={}){
  if(!liveAiIntakeConfigured(env)||typeof reserveCall!=="function")return null;
  const bounded=(value,fallback,min,max)=>Number.isInteger(Number(value))&&Number(value)>=min&&Number(value)<=max?Number(value):fallback;
  const perContact=bounded(env.NAVE_LIVE_AI_MAX_CALLS_PER_CONVERSATION,8,1,12);
  const dayCap=bounded(env.NAVE_LIVE_AI_MAX_CALLS_PER_DAY,300,1,5000);
  // Conservative fixed reserve per call for the bounded Luna request. Actual
  // usage is billed by provider, and this in-memory cap resets on new process.
  const configuredBudget=Number(env.NAVE_LIVE_AI_MAX_DAILY_USD);
  const budget=Number.isFinite(configuredBudget)&&configuredBudget>=0.001&&configuredBudget<=5?configuredBudget:0.30;
  const max=Math.min(dayCap,Math.floor(budget/0.001));
  let day=-1,calls=0;const clients=new Map();
  return async ({raw,stage,contactId,known={},validateAddress,pending=false})=>{
    if(!["idle","awaiting_pickup","awaiting_destination"].includes(stage))return null;
    const input=safeInput(raw);
    if(!input)return null;
    const today=Math.floor((now()-3*3600000)/86400000);
    if(today>day){day=today;calls=0;clients.clear();}
    if(calls>=max)return null;
    let client=clients.get(contactId);
    if(!client||now()-client.started>=30*60*1000){
      if(!client&&clients.size>=10000)return null;
      client={started:now(),uses:0};clients.set(contactId,client);
    }
    if(client.uses>=perContact)return null;
    client.uses++;calls++;
    try{
      const bucket=createHash("sha256").update(String(contactId)).digest("hex");
      if(await reserveCall(max,bucket,perContact)!==true)return null;
      const response=await fetcher(endpoint,{
        method:"POST",redirect:"error",signal:AbortSignal.timeout(timeoutMs),
        headers:{Authorization:"Bearer "+env.OPENAI_API_KEY,"Content-Type":"application/json"},
        body:JSON.stringify({model:"gpt-6-luna",store:false,max_output_tokens:220,reasoning:{effort:"none"},input:[
          {role:"system",content:"Interprete o pedido de endereço em português reduzido. X é palavra privada omitida; NUM é número omitido. Não invente. Índices são zero-based e inclusive. Retorne pickup ou destination apenas quando o papel explícito está claro. Os tokens do endereço devem formar exatamente uma faixa contígua após o pedido. Greeting é só saudação, não pedido; unclear nos demais casos. Não há confirmação, preço ou ordem de corrida. Escolha tone: warm quando o cliente cumprimenta ou pede com cordialidade, direct para quem já sabe o que quer, patient se corrige ou está confuso. Para correction use correction somente se há correção explícita do endereço atual; indices indicam apenas o endereço fornecido. Escreva reply em português brasileiro natural e acolhedor como uma pessoa. Cumprimente no mesmo horário (Bom dia, Boa tarde, Boa noite), responda ao bom humor ou pressa com empatia. Uma única pergunta prática, sem comandos e sem interrogação de cortesia: se pending=true, pergunte se o endereço apresentado está correto; senão stage idle ou awaiting_destination: pra onde deseja ir? awaiting_pickup: de onde sai? Não invente fatos, nomes, números, preços, rotas, motorista, pagamento, reserva ou localização. Escreva também clarification, uma alternativa acolhedora perguntando por bairro ou referência somente se a busca do endereço falhar; não diga que achou algo. Cada texto no máximo 160 caracteres. Não confirme nem prometa qualquer ação."},
          {role:"user",content:JSON.stringify({stage,shape:input.shape,pending})}
        ],text:{format:{type:"json_schema",name:"nave_live_intake",strict:true,schema:{
          type:"object",properties:{role:{type:"string",enum:["greeting","pickup","destination","correction","unclear"]},first:{type:"integer"},last:{type:"integer"},tone:{type:"string",enum:["warm","direct","patient"]},reply:{type:"string"},clarification:{type:"string"}},
          required:["role","first","last","tone","reply","clarification"],additionalProperties:false,
        }}}})
      });
      if(!response.ok){logger.warn("NAVE live address interpretation unavailable");return null;}
      const data=await response.json();
      const blocks=data?.status==="completed"?data.output?.filter(x=>x.role==="assistant"&&x.type==="message").flatMap(x=>x.content??[]):[];
      if(blocks?.length!==1||blocks[0].type!=="output_text"||blocks[0].text.length>700)return null;
      const turn=JSON.parse(blocks[0].text);
      if(!turn||Object.keys(turn).length!==6||!["greeting","pickup","destination","correction","unclear"].includes(turn.role)||!["warm","direct","patient"].includes(turn.tone))return null;
      const field=pending?"confirmation":stage==="awaiting_pickup"?"pickup":"destination";
      const generated={tone:turn.tone,reply:validateProse(turn.reply,field,greetingKind(raw)),
        clarification:validateProse(turn.clarification,"reference")};
      logger.info?.("NAVE natural dialogue response accepted");
      if(generated.reply||generated.clarification)logger.info?.("NAVE natural generated prose accepted");
      if(turn.role==="greeting"&&(known.greeting||/^(?:salve|opa|e ai)(?: tudo bem)?$/.test(input.shape.join(" "))))return {greeting:true,...generated};
      if(!["pickup","destination","correction"].includes(turn.role)||known.pickup||known.destination||known.greeting||raw.includes("?"))return generated;
      if(!Number.isInteger(turn.first)||!Number.isInteger(turn.last)||turn.first<1||turn.last<turn.first||turn.last>=input.tokens.length)return null;
      const prefix=input.shape.slice(0,turn.first).join(" ");
      // The model may resolve ambiguous grammar, but only an explicit directional
      // cue permits role inference. Never silently convert a negation or query.
      if(turn.role==="correction"&&(stage==="idle"||!/\b(?:errei|errado|corrigindo|troque|mudar|verdade|desculpa)\b/.test(prefix)))return generated;
      if(turn.role==="pickup"&&!/\b(?:embarque|origem|estou|to|pega|pegar|sair)\b/.test(prefix))return null;
      if(turn.role==="destination"&&!/\b(?:destino|ir|vou|leva|levar)\b/.test(prefix))return null;
      const first=input.tokens[turn.first],last=input.tokens[turn.last];
      const candidate=raw.slice(first.index,last.index+last[0].length).trim();
      if(!validateAddress(candidate))return null;
      logger.info?.("NAVE live address interpretation accepted");
      return {[turn.role]:candidate,value:candidate,...generated};
    }catch{logger.warn("NAVE live address interpretation unavailable");return null;}
  };
}
module.exports={liveAiIntakeConfigured,createLiveAiIntake,safeInput,validateProse,greetingKind,smallTalk};