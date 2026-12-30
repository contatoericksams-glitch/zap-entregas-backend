"use strict";
// Only known conversational vocabulary and opaque public-place codes leave the service.
const words=new Set(("oi ola oie opa salve fala boa bom dia tarde noite tudo certo bem beleza suave joia tranquilo tranquila obrigado valeu obrigado agradeco amigo mano nave "
+"quero queria pode podemos gostaria estou to tava preciso gostaria favor por pf pfv agora agorinha aqui ali la nao sim sei acho talvez hoje "
+"tenho quantos quanto quais qual como quando onde diga fala explica demora demorar preco valor caro barato fica custa vai bora vamos vamo fechado certinho perfeito isso exatamente correto confirma confirmo confirmar confirmado pode sim prossegue continuar manda mandar aceita aceito "
+"origem embarque destino corrida viagem motorista chamar chama chegou chego cheguei esperando espera vindo caminho ainda ja perto longe embarquei entrei finalize encerre termina pode cancelar "
+"levar leva pegar pega buscar busca passar passa tome saiu sair saindo parto ir vou me eu ele ela voce vc o a os as na no em do da de pra pro para ao ate e com ou so apenas em vez mas antes depois verdade muda troca trocar mude coloque corrige corrigir erro certo errado termine finalizar iniciar inicie comecar "
+"servico funciona consigo consegue fazer testar pagamento dinheiro cartao pix ajuda era sera seraque manda vir").split(" "));
const names={P1:"rodoviária",P2:"poupatempo",P3:"max atacadista",P4:"prefeitura"};
function safeTurn(raw) {
  return raw.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase()
    .replace(/\b(?:rodoviaria|terminal rodoviario|poupa ?tempo|max(?: atacadista)?|prefeitura(?: de toledo)?)\b/g,m=>m.startsWith("poupa")?" P2 ":m.startsWith("max")?" P3 ":m.startsWith("prefeitura")?" P4 ":" P1 ")
    .replace(/(?:https?:\/\/|www\.)\S+|\S+@\S+|(?:\+?\d[\d ().-]{3,}\d)/g," XX ")
    .split(/\s+/).map(chunk=>chunk.replace(/[^\p{L}\d?,!]/gu,"")).filter(Boolean).map(chunk=>{
      const token=chunk.replace(/[?,!]/g,"");const punctuation=chunk.endsWith("?")?"?":"";
      return (words.has(token)||Object.hasOwn(names,token)?token:"XX")+punctuation;
    }).join(" ").replace(/(?:XX ){2,}/g,"XX ").slice(0,240);
}
const actions=["none","confirm","request_driver","edit_pickup","edit_destination","cancel","start_trip","finish_trip"];
function validateTurn(response){
  try{
    if(response.status!=="completed")return null;
    const content=response.output.filter(x=>x.role==="assistant"&&x.type==="message").flatMap(x=>x.content);
    if(content.length!==1||content[0].type!=="output_text"||content[0].text.length>400)return null;
    const t=JSON.parse(content[0].text);
    if(Object.keys(t).length!==4||!actions.includes(t.action)||!["NONE",...Object.keys(names)].includes(t.pickup)||!["NONE",...Object.keys(names)].includes(t.destination)||typeof t.ack!=="string")return null;
    return t;
  }catch{return null;}
}
function turnInput(stage,safe,hasPickup,hasDestination,previous){
  return {
    model:"gpt-6-luna",store:false,max_output_tokens:180,reasoning:{effort:"none"},
    input:[
      {role:"system",content:"Você conversa em português brasileiro casual como atendente simpática da NAVE. Extraia a intenção real da última mensagem e, quando houver código P1–P4 explícito, atribua embarque e/ou destino pelo sentido. XX é conteúdo omitido: não adivinhe. 'confirm' só se confirmou claramente os endereços, 'request_driver' só se pediu a chamada, 'cancel' só se pediu cancelar. Perguntas, condicionais, negação e ironia nunca são ordens. Não assuma chegada. Escreva em ack uma frase curtinha e contextual de acolhimento, resposta à saudação ou reação simples, sem fatos, dados, preço, estado, pergunta, instrução, pedido de dados ou nome próprio. Exemplos de tom: Boa tarde! Tudo certo por aqui.; Claro, sem problema!; Opa, vamos lá! Se não houver nada útil para dizer, deixe ack vazio. O sistema é quem mostra endereços, valores e andamento."},
      {role:"user",content:JSON.stringify({stage,hasPickup,hasDestination,previous,last:safe})}
    ],text:{format:{type:"json_schema",name:"nave_natural_turn",strict:true,schema:{type:"object",properties:{
      action:{type:"string",enum:actions},pickup:{type:"string",enum:["NONE",...Object.keys(names)]},destination:{type:"string",enum:["NONE",...Object.keys(names)]},ack:{type:"string"}
    },required:["action","pickup","destination","ack"],additionalProperties:false}}}
  };
}
function safeAck(s){
 return s.length<=80 && /^[\p{L}\s,.!]+$/u.test(s) && !/\b(?:cheg(?:ou|amos|ando)|aceitou|motorista|confirmad[oa]|endereco|rua|paga(?:mento|r)|tarifa|preco|cobran|despach|solicitad|reais|pix|telefone|numer[oó]|cpf|senha|teste|simulacao)\w*/i.test(s.normalize("NFD").replace(/[\u0300-\u036f]/g,""))?s.trim():"";
}
module.exports={safeTurn,turnInput,validateTurn,safeAck,names};
