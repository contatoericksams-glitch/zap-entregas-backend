'use strict';
const {WebSocket,WebSocketServer}=require('ws');
const {randomUUID}=require('node:crypto');
function addRadio(api){
 const wss=new WebSocketServer({noServer:true,maxPayload:4096});
 const users=new Map(), channels=new Map(), locks=new Map(), calls=new Map();
 const send=(p,msg)=>{if(p.readyState===WebSocket.OPEN&&p.bufferedAmount<65536)p.send(JSON.stringify(msg));};
 const participants=id=>channels.get(id)||new Set();
 const count=id=>new Set([...participants(id)].map(p=>p.uid)).size;
 const to=(id,msg)=>{for(const p of participants(id))send(p,msg);};
 const announce=id=>to(id,{type:'count',count:count(id)});
 const done=(call,reason='ended')=>{
   if(!call||!calls.delete(call.id))return;
   clearTimeout(call.timer);for(const uid of call.ids)if(locks.get(uid)===call)locks.delete(uid);
   if(call.channel)to(call.channel,{type:'end',call:call.id,reason});
   else for(const p of [call.sender,call.receiver])send(p,{type:'end',call:call.id,reason});
   if(call.channel && participants(call.channel).active===call)participants(call.channel).active=null;
 };
 const armed=(c,ms)=>{clearTimeout(c.timer); c.timer=setTimeout(()=>done(c,'timeout'),ms);};
 const go=(c)=>{
   c.live=true;armed(c,60000);
   if(c.receiver)send(c.receiver,{type:'receiving',call:c.id,name:c.name});
   send(c.sender,{type:'granted',call:c.id,sequence:c.sequence});
 };
 const leave=p=>{
   if(!p.channel)return;const id=p.channel;
   if(locks.get(p.uid)?.sender===p)done(locks.get(p.uid));
   const peers=participants(id);peers.delete(p);if(!peers.size)channels.delete(id);
   p.channel=null;announce(id);
 };
 const close=p=>{
   leave(p);
   const call=locks.get(p.uid);if(call && [call.sender,call.receiver].includes(p))done(call);
   const list=users.get(p.uid);list?.delete(p);if(!list?.size)users.delete(p.uid);
 };
 api.radio={
   count, hasUser:(id,uid)=>[...participants(id)].some(p=>p.uid===uid),
   notify:ids=>{for(const id of new Set(ids))for(const p of users.get(id)||[])send(p,{type:'update'});},
   disconnect:(id,token)=>{for(const p of users.get(id)||[])if(!token||p.token===token){close(p);p.close(4001,'Session ended');}},
   endBetween:(a,b)=>{
     const c=locks.get(a);if(c?.receiver && c.ids.includes(b))done(c,'blocked');
     for(const [speaker,listener] of [[a,b],[b,a]]){const group=locks.get(speaker);if(group?.channel)group.exclude.add(listener);}
   },
   eject:(id,uid)=>{for(const p of participants(id))if(p.uid===uid){leave(p);send(p,{type:'left',reason:'Acesso removido pela moderação.'});}}
 };
 function fail(p,m,reason){send(p,{type:'radio-error',reason,sequence:m.sequence});}
 async function control(p,m){
   if(m.type==='arm'){p.armed=m.enabled===true;send(p,{type:'armed',enabled:p.armed});const call=locks.get(p.uid);if(!p.armed&&call?.receiver===p&&call.live)done(call,'audio-off');return;}
   if(m.type==='tune'){
     const c=await api.channel(String(m.channel||'').slice(0,8));
     if(!await api.canTune(c,p.uid)||p.readyState!==WebSocket.OPEN) return fail(p,m,'Frequência indisponível.');
     if(locks.has(p.uid))return fail(p,m,'Encerre a transmissão atual antes de sintonizar.');
     leave(p);let set=channels.get(c.id);
     if(!set)channels.set(c.id,set=new Set());
     if(set.size>=24)return fail(p,m,'Frequência lotada.');
     if(set.active && await api.blocked(set.active.sender.uid,p.uid))set.active?.exclude.add(p.uid);
     if(p.readyState!==WebSocket.OPEN)return;
     p.channel=c.id;p.muted=false;set.add(p);
     send(p,{type:'tuned',channel:c.id,count:count(c.id)});
     if(set.active)send(p,{type:'speaker',name:set.active.name,speaker:set.active.sender.uid,call:set.active.id});
     announce(c.id);return;
   }
   if(m.type==='leave'){leave(p);send(p,{type:'left'});return;}
   if(m.type==='mute'){p.muted=m.enabled===true;return;}
   const call=locks.get(p.uid);
   if(m.type==='release'){if(call?.sender===p && call.sequence===m.sequence)done(call);return;}
   if(m.type==='reject'){if(call?.receiver===p && call.id===m.call)done(call,'rejected');return;}
   if(m.type==='ready' || m.type==='accept'){
     if(p.armed && call?.receiver===p && call.id===m.call && !call.live && m.type===(call.mode==='direct'?'ready':'accept'))go(call);
     return;
   }
   if(m.type!=='talk'||!Number.isSafeInteger(m.sequence))return;
   if(p.lastTalk&&Date.now()-p.lastTalk<250)return fail(p,m,'Aguarde para falar novamente.');
   p.lastTalk=Date.now();
   if(call)return fail(p,m,'Rádio ocupado.');
   if(p.channel&&!m.channel)return fail(p,m,'Saia da frequência antes da chamada individual.');
   const actor=await api.profile(p.uid);
   if(!actor||p.readyState!==WebSocket.OPEN)return;
   const source={id:randomUUID(),sender:p,ids:[p.uid],name:actor.name,sequence:m.sequence,live:false};
   if(m.channel){
     const cid=p.channel;
     if(cid!==m.channel||!await api.canTune(await api.channel(cid),p.uid))return fail(p,m,'Sintonize a frequência antes de falar.');
     const set=participants(cid);
     if(!set.has(p)||set.active||locks.has(p.uid))return fail(p,m,'Frequência ocupada.');
     if(p.muted)return fail(p,m,'Desative o silencioso para falar.');
     source.channel=cid;source.exclude=new Set();
     for(const r of set)if(r!==p&&(r.uid===p.uid||await api.blocked(p.uid,r.uid)))source.exclude.add(r.uid);
     if(!set.has(p)||set.active||locks.has(p.uid))return fail(p,m,'Frequência ocupada.');
     set.active=source;locks.set(p.uid,source);calls.set(source.id,source);
     to(cid,{type:'speaker',name:source.name,speaker:p.uid,call:source.id});go(source);
     return;
   }
   const target=Number(m.target);
   if(!Number.isInteger(target)||!await api.allowed(p.uid,target)||!await api.reciprocal(target,p.uid))return fail(p,m,'Para chamar, o destinatário precisa ter você nos contatos.');
   const preference=(await api.profile(target,true))?.mode;
   if(p.readyState!==WebSocket.OPEN||locks.has(target)||locks.has(p.uid))return fail(p,m,'Rádio ocupado.');
   const peers=[...(users.get(target)||[])].filter(x=>x.readyState===WebSocket.OPEN);
   if(!peers.length)return fail(p,m,'Contato desconectado do rádio. Peça para abrir o NEXTAPP.');
   const individual=peers.filter(x=>!x.channel);
   if(!individual.length)return fail(p,m,'Contato em uma frequência. Peça para voltar ao Rádio individual.');
   const latest=individual.reverse();
   const receiver=latest.find(x=>x.armed)||latest[0];
   const mode=preference==='direct'&&receiver.armed?'direct':'reserved';
   Object.assign(source,{receiver,mode,ids:[p.uid,target]});
   calls.set(source.id,source);for(const uid of source.ids)locks.set(uid,source);
   armed(source,15000);
   send(p,{type:'waiting',sequence:m.sequence,call:source.id});
   send(receiver,{type:'incoming',call:source.id,name:source.name,speaker:p.uid,mode});
 }
 wss.on('connection',(p,r,uid)=>{
   p.uid=uid;p.token=api.hashToken(r);p.alive=true;p.armed=false;
   if(!users.has(uid))users.set(uid,new Set());
   const peers=users.get(uid);if(peers.size>=6){p.close(4003,'Too many devices');return;}
   peers.add(p);send(p,{type:'connected'});
   p.on('pong',()=>p.alive=true);p.on('error',()=>p.terminate());p.on('close',()=>close(p));
   let work=Promise.resolve(), pending=0,n=0,time=Date.now();
   p.on('message',(data,binary)=>{
     if(binary){
       const c=locks.get(uid);
       if(!c?.live || c.sender!==p || !data.length || data.length>2048 || data.length%2)return;
       const now=Date.now();if(!c.sampleStart||now-c.sampleStart>=1000){c.samples=0;c.sampleStart=now;}
       c.samples+=data.length;if(c.samples>40000)return;
       const peers=c.channel?participants(c.channel):[c.receiver];
       for(const r of peers)if(r.armed && !r.muted && r.uid!==uid && !c.exclude?.has(r.uid) && r.readyState===WebSocket.OPEN&&r.bufferedAmount<65536)r.send(data,{binary:true});
       return;
     }
     if(Date.now()-time>10000){time=Date.now();n=0;}
     if(++n>80||++pending>12){p.close(4008,'Rate limited');return;}
     work=work.then(async()=>{if(p.readyState!==WebSocket.OPEN)return;let m;try{m=JSON.parse(data);}catch{return;}if(m&&typeof m==='object')await control(p,m);})
     .catch(()=>fail(p,{},'Rádio indisponível.')).finally(()=>pending--);
   });
 });
 setInterval(()=>{for(const p of wss.clients){if(!p.alive)p.terminate();else {p.alive=false;p.ping();}}},25000).unref();
 return async(r,s,head)=>{
   s.on('error',()=>s.destroy());
   try{
     if(!api.origin(r))throw 0;
     const uid=await api.me(r);if(!uid)throw 0;
     if(!s.destroyed)wss.handleUpgrade(r,s,head,p=>wss.emit('connection',p,r,uid));
   }catch{if(!s.destroyed)s.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');}
 };
}
module.exports={addRadio};
