'use strict';
function createRadio(callback){
 let startTone=null, ws, stopped=true, retry, ctx, audioRequested=false, next=0, srcs=new Set(), mic, work, releasing=false, pending=false, seq=0, granted=false, selected=null, tuneRequest=null, active=null, audioEnabled=false, speaking=false, muted=false, incomingTimeout, buttonConfig=null, holdTimer;
 const state={connected:false,channel:null,count:0,phase:'Desconectado',audio:false,speaker:null,muted:false};
 const report=()=>callback(state);
 const send=m=>{if(ws?.readyState===WebSocket.OPEN)ws.send(JSON.stringify(m));};
 const syncAudio=()=>{
   const enabled=audioEnabled&&ctx?.state==='running';
   if(!enabled)state.audio=false;
   send({type:'arm',enabled});report();
 };
 const resumeAudio=()=>{
   if(!stopped&&audioRequested&&!document.hidden&&ctx?.state!=='running')void enable().catch(()=>{});
 };
 const resetPlayback=()=>{for(const s of srcs)try{s.stop();}catch{}srcs.clear();next=0;};
 const hideIncoming=()=>{clearTimeout(incomingTimeout);document.getElementById('incoming').hidden=true;document.getElementById('incoming').replaceChildren();};
 const stopMic=()=>{mic?.getTracks().forEach(t=>t.stop());mic=null;try{work?.disconnect();}catch{}work=null;};
 const getContext=async()=>{
   if(!ctx){const Audio=window.AudioContext||window.webkitAudioContext;if(!Audio)throw new Error('Áudio não suportado neste navegador.');ctx=new Audio({latencyHint:'interactive'});}
   if(ctx.state!=='running')await ctx.resume();
   if(ctx.state!=='running')throw new Error('Toque novamente para ativar o áudio.');
 };
 const beep=async(n=4)=>{
   if(!audioEnabled||ctx?.state!=='running')return false;
   const t=ctx.currentTime;
   for(let i=0;i<n;i++){
     const o=ctx.createOscillator(),g=ctx.createGain(),start=t+i*.14;
     o.type='sine';o.frequency.value=880;g.gain.setValueAtTime(0,start);g.gain.linearRampToValueAtTime(.12,start+.009);g.gain.exponentialRampToValueAtTime(.001,start+.085);
     o.connect(g).connect(ctx.destination);o.start(start);o.stop(start+.095);
   }
   await new Promise(r=>setTimeout(r,n*140));return true;
 };
 function playback(data){
   if(!audioEnabled || muted || !active || !speaking || ctx?.state!=='running')return;
   const view=new DataView(data);const buf=ctx.createBuffer(1,data.byteLength/2,16000);const out=buf.getChannelData(0);
   for(let i=0;i<out.length;i++)out[i]=view.getInt16(2*i,true)/32768;
   if(next>ctx.currentTime+.45)return;
   const src=ctx.createBufferSource();src.buffer=buf;src.connect(ctx.destination);
   next=Math.max(ctx.currentTime+.045,next);src.start(next);next+=buf.duration;srcs.add(src);src.onended=()=>srcs.delete(src);
 }
 function connect(){
   if(stopped||[WebSocket.OPEN,WebSocket.CONNECTING].includes(ws?.readyState))return;
   const scheme=location.protocol==='https:'?'wss:':'ws:';
   const socket=ws=new WebSocket(scheme+'//'+location.host+'/v11/radio');socket.binaryType='arraybuffer';
   socket.onmessage=async e=>{
     if(socket!==ws||stopped)return;
     if(typeof e.data!=='string'){playback(e.data);return;}
     let m;try{m=JSON.parse(e.data);}catch{return;}
     switch(m.type){
       case 'connected':state.connected=true;state.phase='Conectado';syncAudio();if(selected)send({type:'tune',channel:selected});break;
       case 'armed':state.audio=m.enabled===true&&audioEnabled&&ctx?.state==='running';break;
       case 'update':callback(state,true);return;
       case 'tuned':selected=m.channel;tuneRequest=null;state.channel=m.channel;state.count=m.count;state.phase='Frequência sintonizada';state.muted=false;muted=false;break;
       case 'count':state.count=m.count;break;
       case 'left':selected=null;tuneRequest=null;state.channel=null;state.count=0;state.speaker=null;state.phase=m.reason||'Conectado';speaking=false;active=null;resetPlayback();break;
       case 'radio-error':if(m.sequence!=null && m.sequence!==seq)return;state.phase=m.reason;pending=false;granted=false;tuneRequest=null;clearTimeout(holdTimer);stopMic();break;
       case 'waiting':if(m.sequence!==seq||releasing)break;state.phase='Aguardando o destinatário. Continue segurando.';break;
       case 'granted':if(m.sequence!==seq||releasing){send({type:'release',sequence:m.sequence});break;}granted=true;pending=false;state.phase='Transmitindo';break;
       case 'incoming':{
         active=m.call;speaking=false;state.phase='Chamada de '+m.name;const box=document.getElementById('incoming');box.hidden=false;box.replaceChildren();
         const line=document.createElement('p');line.textContent=m.name+' está chamando pelo rádio.';box.append(line);
         const reject=document.createElement('button');reject.textContent='Recusar';reject.className='light';reject.onclick=()=>{send({type:'reject',call:m.call});hideIncoming();};box.append(reject);
         incomingTimeout=setTimeout(hideIncoming,16000);
         const response=m.mode==='direct'?'ready':'accept';
         if(ctx?.state==='running'&&audioEnabled){
           const heard=await beep();
           if(active!==m.call||box.hidden)break;
           if(heard&&m.mode==='direct'&&ctx.state==='running'){send({type:response,call:m.call});hideIncoming();break;}
           if(heard&&ctx.state==='running'){
             const accept=document.createElement('button');accept.textContent='Ouvir chamada';accept.className='orange';
             accept.onclick=()=>{if(active===m.call){send({type:response,call:m.call});hideIncoming();}};
             box.prepend(accept);break;
           }
         }
         const accept=document.createElement('button');accept.textContent='Ouvir chamada';accept.className='orange';
         accept.onclick=async()=>{
           accept.disabled=true;
           try{
             await enable();
             if(active===m.call&&!box.hidden&&await beep()&&active===m.call&&!box.hidden){
               send({type:response,call:m.call});hideIncoming();
             }
           }catch{if(active===m.call&&!box.hidden)line.textContent='Toque em Ouvir chamada para liberar o som nesta chamada.';}
           finally{accept.disabled=false;}
         };
         box.prepend(accept);break;
       }
       case 'speaker':active=m.call;speaking=true;state.speaker=m.name;if(!pending&&!granted)state.phase='Recebendo';break;
       case 'receiving':active=m.call;speaking=true;state.speaker=m.name;state.phase='Recebendo';hideIncoming();break;
       case 'end':
         if(active===m.call){active=null;speaking=false;state.speaker=null;hideIncoming();if(m.reason!=='ended')resetPlayback();}
         if(granted||pending){granted=false;pending=false;stopMic();clearTimeout(holdTimer);}
         state.phase=m.reason==='rejected'?'Chamada recusada':m.reason==='timeout'?'Tempo de chamada encerrado':state.channel?'Frequência sintonizada':'Conectado';
         break;
     }
     report();
   };
   socket.onclose=e=>{
     if(socket!==ws)return;
     state.connected=false;state.audio=false;state.channel=null;state.count=0;state.speaker=null;state.phase='Desconectado';granted=false;pending=false;hideIncoming();stopMic();clearTimeout(holdTimer);report();
     if(!stopped&&e.code!==4001)retry=setTimeout(connect,2500);else if(e.code===4001)callback(state,true);
   };
 }
 async function enable(){
   audioRequested=true;
   const activating=getContext(), context=ctx;
   await activating;
   if(stopped||ctx!==context)return;
   audioEnabled=true;
   context.onstatechange=syncAudio;
   syncAudio();
 }
 function setTone(enabled){
   if(enabled&&!startTone){startTone=new Audio();startTone.preload='auto';startTone.src='/v11/api/ptt-tone';}
   if(!enabled&&startTone){startTone.pause();startTone.removeAttribute('src');startTone.load();startTone=null;}
 }
 function playStartTone(){
   const sound=startTone;
   if(!sound||sound.readyState<2)return Promise.resolve();
   sound.currentTime=0;
   return new Promise(resolve=>{
     const done=()=>{clearTimeout(timer);sound.removeEventListener('ended',done);resolve();};
     const timer=setTimeout(()=>{sound.pause();done();},340);
     sound.addEventListener('ended',done,{once:true});
     try{Promise.resolve(sound.play()).catch(done);}catch{done();}
   });
 }
 async function start(config){
   if(pending||granted||!state.connected||!config || (!config.target&&!config.channel))return;
   if(!navigator.mediaDevices?.getUserMedia){state.phase='O rádio precisa de HTTPS e permissão de microfone.';report();return;}
   releasing=false;pending=true;
   const current=++seq;
   state.phase='Preparando microfone…';report();
   try{
     const warming=getContext();
     const cue=playStartTone();
     await warming;
     if(!ctx.audioWorklet)throw new Error('Rádio incompatível com este navegador.');
     await ctx.audioWorklet.addModule('capture.js');
     if(current!==seq||releasing)return;
     await cue;if(current!==seq||releasing)return;
     const stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true}});
     if(current!==seq||releasing||!state.connected){stream.getTracks().forEach(t=>t.stop());return;}
     mic=stream;
     work=new AudioWorkletNode(ctx,'capture');
     ctx.createMediaStreamSource(mic).connect(work);
     work.port.onmessage=e=>{if(granted&&!releasing&&current===seq&&ws?.readyState===1&&ws.bufferedAmount<32768)ws.send(e.data);};
     send({type:'talk',sequence:current,...config});
     holdTimer=setTimeout(release,62000);
   }catch(e){if(current===seq&&!releasing){pending=false;stopMic();state.phase=e.name==='NotAllowedError'?'Permita o acesso ao microfone para falar.':e.message||'Microfone indisponível.';report();}}
 }
 function release(){
   if(!pending&&!granted)return;
   releasing=true;pending=false;granted=false;clearTimeout(holdTimer);stopMic();send({type:'release',sequence:seq});
   state.phase=state.channel?'Frequência sintonizada':state.connected?'Conectado':'Desconectado';report();
 }
 const restore=()=>{if(stopped||document.hidden)return;clearTimeout(retry);connect();resumeAudio();};
 window.addEventListener('blur',release);
 window.addEventListener('focus',restore);window.addEventListener('online',restore);
 document.addEventListener('visibilitychange',()=>{if(document.hidden)release();else restore();});
 // On returning to the app, the browser may only unlock audio on another user interaction.
 document.addEventListener('click',e=>{
   if(e.isTrusted&&!stopped&&!document.hidden&&!e.target?.closest?.('#incoming')&&(!audioEnabled||ctx?.state!=='running'))void enable().catch(()=>{});
 },true);
 document.addEventListener('keydown',e=>{if(e.code==='F8'&&buttonConfig){e.preventDefault();if(!e.repeat)start(buttonConfig());}});
 document.addEventListener('keyup',e=>{if(e.code==='F8'&&buttonConfig){e.preventDefault();release();}});
 return {
   state,connect:()=>{if(stopped){stopped=false;connect();}},
   stop:()=>{setTone(false);stopped=true;clearTimeout(retry);release();hideIncoming();ws?.close();ws=null;state.connected=false;state.channel=null;state.count=0;state.speaker=null;state.phase='Desconectado';selected=null;muted=false;audioRequested=false;audioEnabled=false;state.audio=false;ctx?.close().catch(()=>{});ctx=null;active=null;},
   enable,release,setTone,
   tune:id=>{if(state.connected){tuneRequest=id;send({type:'tune',channel:id});}},
   leave:()=>{const wasTuning=!!(selected||tuneRequest||state.channel);selected=null;tuneRequest=null;if(wasTuning)send({type:'leave'});},
   mute:()=>{muted=!muted;state.muted=muted;send({type:'mute',enabled:muted});if(muted)resetPlayback();report();},
   bind:(btn,config)=>{
     buttonConfig=btn?config:null;
     if(!btn)return;
     btn.addEventListener('pointerdown',e=>{if(e.button!==0)return;e.preventDefault();btn.setPointerCapture(e.pointerId);start(config());});
     for(const type of ['pointerup','pointercancel','lostpointercapture'])btn.addEventListener(type,release);
     btn.addEventListener('keydown',e=>{if(['Space','Enter'].includes(e.code)){e.preventDefault();if(!e.repeat)start(config());}});
     btn.addEventListener('keyup',e=>{if(['Space','Enter'].includes(e.code)){e.preventDefault();release();}});
   }
 };
}
