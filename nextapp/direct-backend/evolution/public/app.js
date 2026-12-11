'use strict';
const $=id=>document.getElementById(id), W=$('workspace');
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=t=>new Date(Number(t)).toLocaleString('pt-BR',{dateStyle:'short',timeStyle:'short'});
const tabs=[['chat','Conversas','Conversas'],['users','Contatos','Contatos'],['radio','Rádio','Rádio'],['folder','Arquivos Rápidos','Arquivos'],['user','Perfil','Perfil']];
let data=null,authForm='login',newId='',tab='chat',view='individual',userId=0,channelId='',mobileDetail=false,channels=[],files=[],messages=[],draft='',search='',page=0,refreshTimer,noticeTimer,installEvent,refSequence=0,unread=false,historyBefore=null;
let recording,recStream,recTimer,voiceDraft=null,transfer,inviteRequired=false,openTest=false,modeSaving=false;
const radio=createRadio((s,update)=>{updateRadio();if(update){unread=true;badge();scheduleRefresh();}});
const badge=()=>{$('notifications').classList.toggle('unread',unread);};
const avatar=(p,cls='avatar')=>'<span class="'+cls+'">'+(p?.photo?'<img src="'+esc(p.photo)+'" alt="">':esc(p?.name?.slice(0,2).toUpperCase()||'NX'))+'</span>';
const note=(s,bad=false)=>{clearTimeout(noticeTimer);$('notice').textContent=(bad?'Atenção: ':'')+s;if(s)noticeTimer=setTimeout(()=>$('notice').textContent='',6200);};
const api=async(op,payload={})=>{
 const res=await fetch('api/'+op,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
 const r=await res.json().catch(()=>({}));if(!res.ok)throw Object.assign(new Error(r.error||'Não foi possível conectar. Tente novamente.'),{status:res.status});return r;
};
const attempt=async fn=>{try{await fn();}catch(e){note(e.message,true);}};
const action=(label,name,opts='')=>'<button type="button" '+opts+' data-act="'+name+'">'+label+'</button>';
const heading=(name,extra='')=>'<div class="title"><h1>'+name+'</h1>'+extra+'</div>';
const contacts=()=>data?.contacts.filter(c=>!c.blocked)||[];
const person=()=>[...contacts(),...(data?.conversations||[])].find(p=>p.id===userId);
const fileData=f=>new Promise((ok,bad)=>{const r=new FileReader();r.onerror=bad;r.onload=()=>ok(String(r.result));r.readAsDataURL(f);});
const pane=(left,right)=>'<aside class="list">'+left+'</aside><section class="detail">'+right+'</section>';
const field=(label,name,props='')=>'<label>'+label+'<input name="'+name+'" '+props+'></label>';
const nextId=(name='target',id='')=>field('NEXT ID',name,'inputmode="numeric" pattern="[0-9]{5}" maxlength="5" required value="'+esc(id)+'"');
const password=()=>field('Senha','password','type="password" minlength="12" maxlength="256" required autocomplete="'+(authForm==='login'?'current-password':'new-password')+'"');
const row=(name,desc,id,img,active,kind)=>'<button class="item '+(active?'active':'')+'" type="button" data-act="'+kind+'" data-id="'+esc(id)+'">'+img+'<span class="copy"><strong>'+esc(name)+'</strong><small>'+esc(desc)+'</small></span></button>';
const match=(...a)=>!search||a.some(x=>String(x).toLocaleLowerCase('pt-BR').includes(search.toLocaleLowerCase('pt-BR')));
function renderAuth(){
 $('nav').hidden=true;$('notifications').hidden=true;$('identity').replaceChildren();W.className='workspace guest';W.dataset.tab='';
 const names={login:'Entre com seu NEXT ID',register:'Crie sua conta',verify:'Confirme seu e-mail',recover:'Recupere sua conta',reset:'Escolha uma nova senha'};
 const email=field('E-mail','email','type="email" autocomplete="email" maxlength="254" required');
 const token=field('Código do e-mail','token','required maxlength="64" autocomplete="one-time-code"');
 let fields=authForm==='login'?nextId('id',newId)+password():authForm==='register'?field('Como quer ser chamado?','name','maxlength="28" autocomplete="name" required')+(openTest?'':email)+password():authForm==='verify'?token:authForm==='recover'?email:token+password();
 if(authForm==='register'&&inviteRequired)fields+=field('Código de convite','invite','type="password" autocomplete="off" maxlength="200" required');
 if(!openTest&&authForm==='register')fields+='<details><summary>Já tenho ID da versão anterior</summary>'+field('NEXT ID anterior','id','inputmode="numeric" pattern="[0-9]{5}" maxlength="5"')+field('Chave de vínculo do seu dispositivo','legacyKey','type="password" pattern="[a-f0-9]{64}" maxlength="64"')+'<p class="muted">Use apenas se tiver a chave da sua instalação anterior. Uma conta já confirmada pode entrar com seu ID e senha.</p></details>';
 W.innerHTML='<section class="panel auth">'+heading(names[authForm])+'<p class="muted">Uma conta. Um ID. Sem número de telefone.</p><form data-form="'+authForm+'">'+fields+'<button class="orange">'+({login:'Entrar',register:openTest?'Criar conta':'Enviar confirmação',verify:'Confirmar conta',recover:'Solicitar código',reset:'Salvar senha'}[authForm])+'</button></form><p id="authHint" class="notice"></p><div class="links">'+Object.keys(names).filter(x=>x!==authForm&&(!openTest||['login','register'].includes(x))).map(x=>action(({login:'Entrar',register:'Cadastrar',verify:'Tenho um código',recover:'Esqueci a senha',reset:'Redefinir senha'}[x]),'auth-'+x,'class="light"')).join('')+'</div><p class="desktopnote">Uma empresa do grupo Erick Sams</p></section>';
 W.setAttribute('aria-busy','false');
}
function render(){
 if(!data)return renderAuth();
 const p=person(), me=data.profile, c=channels.find(x=>x.id===channelId), mode=radio.state;
 $('identity').innerHTML=avatar(me);
 $('notifications').hidden=false;badge();
 $('nav').hidden=false;$('nav').innerHTML=tabs.map(([key,title,short])=>action(icon(key)+short,'tab-'+key,'aria-label="'+title+'" '+(tab===key?'class="active" aria-current="page"':''))).join('');
 let left='',right='';
 const finder=placeholder=>'<input id="filter" type="search" aria-label="'+placeholder+'" placeholder="'+placeholder+'" value="'+esc(search)+'">';
 if(tab==='chat'){
   const checked=[...new Map([...data.conversations,...contacts()].map(x=>[x.id,x])).values()];
   left=heading('Conversas',action(icon('plus')+' Nova','tab-users','class="orange"'))+'<div class="statusrow">'+action(avatar(me)+'Meu status','tab-user')+contacts().filter(x=>x.status).map(x=>action(avatar(x)+esc(x.name),'status','data-id="'+x.id+'"')).join('')+'</div>'+finder('Buscar conversas');
   left+=checked.filter(x=>match(x.name,x.id)).map(x=>row(x.name,'NEXT ID '+x.id,x.id,avatar(x),x.id===userId,'pick-user')).join('')||'<p class="empty">Nenhuma conversa por aqui. Adicione alguém pelo NEXT ID.</p>';
   if(p){
     right=action('‹ Conversas','chat-back','class="light mobile-back"')+'<div class="title"><div class="row">'+avatar(p)+'<div><h2>'+esc(p.name)+'</h2><small>NEXT ID '+p.id+'</small></div></div>'+action(icon('radio')+' Rádio','radio-individual','class="orange"')+'</div><div class="panel"><div id="history" class="history" role="log" aria-live="off"></div><form data-form="message" class="composer"><input id="draft" name="body" maxlength="2000" placeholder="Escreva uma mensagem" aria-label="Mensagem" value="'+esc(draft)+'">'+action(icon('mic'),'record','class="light" id="recordButton" aria-label="Gravar áudio"')+'<button class="orange" aria-label="Enviar mensagem">'+icon('send')+'</button></form><div id="voiceBox"></div></div>';
   }else right='<div class="panel empty">Escolha um contato para começar.</div>';
 }else if(tab==='users'){
   left=heading('Contatos')+'<form data-form="contact" class="panel">'+nextId()+'<button class="orange">'+icon('plus')+' Adicionar</button></form>'+finder('Buscar por nome ou ID');
   left+=data.contacts.filter(x=>match(x.name,x.id)).map(x=>row(x.name,'NEXT ID '+x.id+(x.blocked?' · Bloqueado':x.favorite?' · Favorito':''),x.id,avatar(x),x.id===userId,'pick-user')).join('')||'<p class="empty">Sua lista está vazia.</p>';
   const chosen=data.contacts.find(x=>x.id===userId);
   right=chosen?'<div class="panel profile">'+avatar(chosen,'profilepic')+'<h2>'+esc(chosen.name)+'</h2><p class="muted">NEXT ID '+chosen.id+'</p><p class="wrap">'+esc(chosen.bio)+'</p><div class="actions">'+(chosen.blocked?'':action('Conversar','tab-chat')+action('Rádio','radio-individual','class="orange"')+action(chosen.favorite?'Remover favorito':'Favoritar','favorite','class="light"'))+action(chosen.blocked?'Desbloquear':'Bloquear','block','class="light"')+'</div></div>':'<div class="panel empty">Selecione um contato para conversar, chamar no rádio ou gerenciar sua lista.</div>';
 }else if(tab==='radio'){
   const isGroup=view==='group';
   left=heading(isGroup?'Frequências disponíveis':'Contatos de rádio')+finder(isGroup?'Buscar por nome ou canal':'Buscar por nome ou ID');
   if(isGroup){
     left+='<div id="channelList">'+channelRows()+'</div><form data-form="channel-create" class="panel"><h2>Criar frequência</h2>'+field('Nome do canal','name','maxlength="56" required')+'<label class="checklabel"><input type="checkbox" name="private"> Frequência privada · somente convidados</label><button class="orange">Criar frequência</button></form>';
   }else left+=contacts().filter(x=>match(x.name,x.id)).map(x=>row(x.name,'NEXT ID '+x.id,x.id,avatar(x),x.id===userId,'pick-user')).join('')||'<p class="empty">Adicione um contato. Para receber, ele precisa ter você na lista dele.</p>';
   right='<div class="seg">'+action('Rádio individual','radio-individual',view==='individual'?'class="active"':'')+action('Frequências','radio-group',isGroup?'class="active"':'')+'</div><section class="radio"><div class="indicator" id="radioPhase"></div><h2>'+esc(isGroup?(c?'CH '+c.id:'Frequências'):(p?.name||'Rádio individual'))+'</h2><p><strong>'+esc(isGroup?(c?.name||'Escolha uma frequência'):(p?'NEXT ID '+p.id:'Selecione um contato'))+'</strong></p><small id="radioCount"></small><div class="actions small-actions">'+action('Ativar áudio','arm','class="light" id="arm"')+'</div><div class="wave" id="wave" aria-hidden="true">'+Array.from({length:39},(_,i)=>'<i style="height:'+Math.round(5+Math.abs(Math.sin(i*2.4)*35))+'px"></i>').join('')+'</div>'+action(icon('mic')+'PTT','ptt','id="ptt" class="ptt" aria-label="Pressione e segure para falar"')+'<strong>Pressione e fale</strong><small id="radioSpeaker"></small><div class="actions small-actions">'+(isGroup&&c?action('Sintonizar','tune','class="light" id="tune"')+action('Silenciar','mute','class="light" id="mute"'): '')+'</div></section><p class="desktopnote">F8 funciona nesta janela, em foco. No celular, use o botão PTT com o app aberto.</p>';
   if(isGroup&&c){
     const manager=c.owner===me.id||c.moderator;
     right+='<div class="panel"><div class="actions">'+action(c.favorite?'Remover favorito':'Favoritar frequência','channel-fav','class="light"')+action('Ver denúncias','reports','class="light" '+(manager?'':'hidden'))+'</div><p id="reportView" class="wrap"></p><form data-form="channel-report"><h3>Relatar problema no canal</h3>'+nextId()+field('Motivo','note','maxlength="500" required')+'<button>Enviar denúncia</button></form>'+(manager?'<form data-form="channel-manage"><h3>Moderação</h3>'+nextId()+'<label>Ação<select name="action"><option value="invite">Convidar / desbloquear</option><option value="ban">Remover e bloquear</option>'+(c.owner===me.id?'<option value="mod-on">Dar função de moderador</option><option value="mod-off">Remover moderação</option>':'')+'</select></label><button>Aplicar</button></form>':'')+'</div>';
   }
 }else if(tab==='folder'){
   left=heading('Arquivos Rápidos')+finder('Buscar arquivos')+'<div id="fileList">'+fileRows()+'</div>';
   right='<div class="panel"><h2>Enviar arquivo</h2><p class="muted">O arquivo fica acessível só para você e o destinatário, até vencer. Limite de 2 MB por arquivo.</p><form data-form="file-send">'+nextId()+'<label>Expiração<select name="hours"><option value="24">24 horas</option><option value="1">1 hora</option><option value="72">72 horas</option></select></label><label>Arquivo<input name="file" type="file" required></label><button class="orange">Enviar arquivo</button> '+action('Cancelar envio','cancel-upload','class="light" id="cancelUpload" hidden')+'<progress id="fileProgress" class="progress" max="100" value="0" hidden></progress></form><p class="muted">Cópias já baixadas não podem ser apagadas pelo NEXTAPP.</p></div>';
 }else{
   left=heading('Meu perfil')+'<div class="panel profile">'+avatar(me,'profilepic')+'<h2>'+esc(me.name)+'</h2><p class="muted">NEXT ID '+me.id+'</p><p class="wrap">'+esc(me.bio)+'</p>'+action('Compartilhar ID','share','class="orange"')+'</div><form class="panel" data-form="profile"><h2>Editar perfil</h2>'+field('Nome','name','maxlength="28" required value="'+esc(me.name)+'"')+field('Frase','bio','maxlength="100" value="'+esc(me.bio)+'"')+'<label>Foto JPG, PNG ou WebP (até 110 KB)<input name="photo" type="file" accept="image/jpeg,image/png,image/webp"></label><button>Salvar perfil</button> '+(me.photo?action('Remover foto','remove-photo','class="light"'):'')+'</form>';
   right='<div class="panel"><h2>Meu status</h2><p class="muted">Visível aos seus contatos por até 12 horas.</p>'+(me.status?'<p class="wrap">'+esc(me.status)+'</p><small>Até '+fmt(me.statusUntil)+'</small>':'')+'<form data-form="status">'+field('O que está acontecendo?','status','maxlength="140" required')+'<button class="orange">Publicar status</button> '+(me.status?action('Apagar status','remove-status','class="light"'):'')+'</form></div><div class="panel"><h2>Recepção de rádio</h2><div class="mode" id="receiveMode" role="group" aria-label="Modo de recepção">'+action('Direto','direct',me.mode==='direct'?'class="active" aria-pressed="true"':'aria-pressed="false"')+action('Reservado','reserved',me.mode==='reserved'?'class="active" aria-pressed="true"':'aria-pressed="false"')+'</div><p class="muted" id="receiveHint">'+(me.mode==='direct'?'Quatro bipes, depois a voz.':'Quatro bipes, depois você escolhe se vai ouvir.')+' Requer áudio ativado e NEXTAPP aberto.</p><p class="notice" id="receiveResult" role="status" aria-live="polite" hidden></p></div><div class="panel"><h2>Conta e privacidade</h2><p class="muted">Seu e-mail não aparece no perfil. O rádio individual só chama quem adicionou você de volta.</p>'+action('Sair da conta','logout','class="light"')+'</div>';
 }
 W.className='workspace'+(tab==='chat'&&p&&mobileDetail?' mobile-chat':'');W.dataset.tab=tab;W.innerHTML=pane(left,right);W.setAttribute('aria-busy','false');
 radio.bind($('ptt'),()=>view==='group'&&mode.channel===channelId?{channel:channelId}:view==='individual'&&p?{target:p.id}:null);
 updateRadio();drawMessages();drawVoice();
}
function channelRows(){
 return channels.filter(x=>match(x.name,x.id)).map(x=>row(x.name,'CH '+x.id+' · '+(x.id===radio.state.channel?radio.state.count:x.count)+' ouvintes'+(x.private?' · Privada':'')+(x.favorite?' · Favorita':''),x.id,avatar({name:'CH'}),x.id===channelId,'pick-channel')).join('')||'<p class="empty">Nenhuma frequência disponível.</p>';
}
function fileRows(){
 const list=files.filter(x=>match(x.name));
 if(!list.length)return '<p class="empty">Nenhum arquivo disponível.</p>';
 return '<ul class="file-list">'+list.map(f=>'<li class="wrap"><strong>'+esc(f.name)+'</strong><br><small>'+Math.ceil(f.size/1024)+' KB · '+(f.sender===data.profile.id?'Enviado para '+f.recipient:'Recebido de '+f.sender)+'<br>Disponível até '+fmt(f.expires)+'</small><div class="actions"><a href="api/download?id='+encodeURIComponent(f.id)+'" download>Baixar arquivo</a>'+(f.sender===data.profile.id?action('Remover acesso','file-delete','class="light" data-id="'+esc(f.id)+'"'):'')+'</div></li>').join('')+'</ul>';
}
let shown='';
function drawMessages(force=false){
 const h=$('history');if(!h)return;
 const content=(messages.length>=60?action('Mensagens anteriores','older','class="light"'):'')+(messages.map(m=>'<div class="bubble wrap '+(m.sender===data.profile.id?'me':'')+'">'+(m.kind==='audio'?'<audio controls preload="none" src="api/download-audio?id='+encodeURIComponent(m.id)+'"></audio>':esc(m.body))+'<small>'+fmt(m.created)+'</small></div>').join('')||'<p class="empty">Ainda não há mensagens.</p>');
 if(!force&&h.innerHTML&&shown===content)return;
 if([...h.querySelectorAll('audio')].some(a=>!a.paused&&!a.ended))return;
 h.innerHTML=content;shown=content;if(!historyBefore)h.scrollTop=h.scrollHeight;
}
function drawVoice(){
 const v=$('voiceBox');if(!v)return;
 const b=$('recordButton');if(b){b.innerHTML=recording?icon('check'):icon('mic');b.setAttribute('aria-label',recording?'Parar gravação':'Gravar áudio');}
 v.replaceChildren();
 if(recording){v.textContent='Gravando… toque para parar (até 45 segundos).';return;}
 if(!voiceDraft)return;
 const audio=document.createElement('audio');audio.controls=true;audio.src=voiceDraft.body;
 const btn=document.createElement('button');btn.type='button';btn.dataset.act='send-voice';btn.textContent='Enviar áudio';
 const undo=document.createElement('button');undo.type='button';undo.dataset.act='drop-voice';undo.className='light';undo.textContent='Descartar';
 v.append(audio,btn,undo);
}
function updateRadio(){
 const s=radio.state;if(!$('radioPhase'))return;
 const phase=s.connected&&s.phase==='Conectado'?(view==='individual'?'Rádio individual conectado':'Escolha uma frequência'):s.phase;
 $('radioPhase').textContent=phase.toLocaleUpperCase('pt-BR');
 $('radioCount').textContent=s.channel&&view==='group'?s.count+' ouvintes sintonizados':'';
 $('radioSpeaker').textContent=s.speaker?'No ar: '+s.speaker:'';
 const live=s.phase==='Transmitindo'||s.phase==='Recebendo';
 $('wave').classList.toggle('live',live);$('ptt').classList.toggle('live',live);
 $('ptt').disabled=!s.connected||(view==='group'?s.channel!==channelId:!person());
 $('arm').textContent=s.audio?'Áudio ativado neste celular':'Ativar áudio';$('arm').disabled=s.audio||!s.connected;
 if($('tune')){$('tune').textContent=s.channel===channelId?'Sair da frequência':'Sintonizar';$('tune').disabled=!s.connected;}
 if($('mute')){$('mute').textContent=s.muted?'Reativar som':'Silenciar';$('mute').disabled=s.channel!==channelId;}
}
async function readMessages({older=false}={}){
 if(!data||tab!=='chat'||!person())return;
 const target=userId;const before=older?Number(messages[0]?.created):null;
 try{const r=await api('messages',{target,before});if(target!==userId)return;
 if(older){historyBefore=before;messages=[...r.messages,...messages];}
 else if(!historyBefore){messages=r.messages;}else {const old=new Map(messages.map(v=>[v.id,v]));for(const m of r.messages)old.set(m.id,m);messages=[...old.values()].sort((a,b)=>a.created-b.created);}
 drawMessages(older);
 }catch(e){if(e.status===403){messages=[];drawMessages(true);}else if(e.status!==401)note(e.message,true);}
}
async function refresh(redraw=false){
 if(!data)return;
 const n=++refSequence;
 try{
   const r=await api('state');
   if(n!==refSequence||!data)return;
   data=r;
   if(tab==='folder'){files=(await api('files')).files;if($('fileList'))$('fileList').innerHTML=fileRows();}
   if(tab==='radio'&&view==='group'){channels=(await api('channels')).channels;if($('channelList'))$('channelList').innerHTML=channelRows();}
   if(redraw || (!W.contains(document.activeElement)&&!recording&&!voiceDraft&&!transfer&&(!draft||tab!=='chat')&&!['radio','user'].includes(tab)&&![...W.querySelectorAll('audio')].some(a=>!a.paused)))render();
   await readMessages();
 }catch(e){if(e.status===401){data=null;radio.stop();render();}else if(redraw)note(e.message,true);}
}
function scheduleRefresh(){clearTimeout(refreshTimer);refreshTimer=setTimeout(()=>refresh(),180);}
function resetThread(){draft='';messages=[];historyBefore=null;voiceDraft=null;shown='';}
async function go(next){
 if(transfer){note('Conclua ou cancele o envio para trocar de aba.');return;}
 if(recording){note('Pare a gravação antes de trocar de aba.');return;}
 if(tab==='radio'&&next!=='radio')radio.release();
 tab=next;search='';mobileDetail=false;
 ++page;
 if(tab==='folder'){files=(await api('files')).files;}
 if(tab==='radio'&&view==='group'){channels=(await api('channels')).channels;}
 render();await readMessages();
}
function upload(fields,progress){
 return new Promise((resolve,reject)=>{
   const xhr=new XMLHttpRequest();transfer=xhr;
   xhr.open('POST','api/file-send');xhr.setRequestHeader('Content-Type','application/json');xhr.timeout=40000;
   xhr.upload.onprogress=e=>{if(e.lengthComputable)progress(Math.round(e.loaded/e.total*100));};
   xhr.onload=()=>{let r={};try{r=JSON.parse(xhr.responseText);}catch{}if(xhr.status>=200&&xhr.status<300)resolve(r);else reject(new Error(r.error||'Falha no envio.'));};
   xhr.onerror=()=>reject(new Error('Falha de conexão.'));xhr.ontimeout=()=>reject(new Error('O envio demorou demais.'));
   xhr.onabort=()=>reject(new Error('Envio cancelado.'));
   xhr.send(JSON.stringify(fields));
 });
}
async function toggleRecording(){
 if(recording){recording.stop();return;}
 if(!person())return;
 if(!window.MediaRecorder||!navigator.mediaDevices?.getUserMedia)throw new Error('Gravação indisponível neste navegador.');
 let tx=userId;
 const stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true}});
 if(tx!==userId||tab!=='chat'||!data){stream.getTracks().forEach(t=>t.stop());return;}
 recStream=stream;const types=['audio/webm;codecs=opus','audio/ogg;codecs=opus','audio/mp4'];
 const mt=types.find(x=>MediaRecorder.isTypeSupported(x));const chunks=[];
 let r;try{r=new MediaRecorder(stream,{...(mt?{mimeType:mt}:{}),audioBitsPerSecond:32000});}catch(e){stream.getTracks().forEach(t=>t.stop());throw e;}
 r.ondataavailable=e=>{if(e.data.size)chunks.push(e.data);};
 r.onstop=async()=>{clearTimeout(recTimer);stream.getTracks().forEach(t=>t.stop());recStream=null;recording=null;
   if(chunks.length&&userId===tx&&data){
     const blob=new Blob(chunks,{type:r.mimeType.split(';')[0]});
     if(blob.size>500000){note('O áudio ultrapassou 500 KB. Grave um trecho menor.',true);}
     else voiceDraft={id:crypto.randomUUID(),target:tx,kind:'audio',body:await fileData(blob)};
   }drawVoice();
 };
 r.onerror=()=>{recStream?.getTracks().forEach(t=>t.stop());recording=null;clearTimeout(recTimer);drawVoice();note('O microfone interrompeu a gravação.',true);};
 r.start();recording=r;recTimer=setTimeout(()=>{if(r.state==='recording')r.stop();},45000);drawVoice();
}
let textAttempt=null;
W.addEventListener('submit',e=>{e.preventDefault();const form=e.target;const op=form.dataset.form;if(!op)return;
 const values=Object.fromEntries(new FormData(form));const submit=e.submitter||form.querySelector('button');if(submit?.disabled)return;if(submit)submit.disabled=true;
 attempt(async()=>{try{
   if(!data){
     const r=await api(op,values);
     if(op==='login'){newId='';data=await api('state');tab='chat';resetThread();render();radio.connect();return;}
     if(op==='register'){newId=r.id;authForm=r.verifiedImmediately?'login':'verify';render();$('authHint').textContent='Guarde seu NEXT ID '+r.id+(r.verifiedImmediately?'. Ele já está ativo. Entre com a senha que você escolheu.':'. Informe o código enviado ao seu e-mail.');return;}
     if(op==='recover'){authForm='reset';render();$('authHint').textContent='Se houver conta com esse e-mail, o código foi solicitado.';return;}
     authForm='login';render();$('authHint').textContent=op==='verify'?'E-mail confirmado. Entre com seu NEXT ID.':'Senha atualizada. Entre novamente.';return;
   }
   if(op==='message'){
     const body=String(values.body||'').trim();if(!body)return;
     if(!textAttempt||textAttempt.body!==body||textAttempt.target!==userId)textAttempt={id:crypto.randomUUID(),target:userId,body};
     await api('message',textAttempt);textAttempt=null;draft='';if($('draft'))$('draft').value='';await readMessages();return;
   }
   if(op==='contact'){await api('contact',values);userId=Number(values.target);await refresh(true);note('Contato adicionado.');return;}
   if(op==='profile'){const f=values.photo;delete values.photo;if(f?.size){if(f.size>110000)throw new Error('Foto acima de 110 KB.');values.photo=await fileData(f);}await api('profile',values);await refresh(true);note('Perfil atualizado.');return;}
   if(op==='status'){await api('profile',values);await refresh(true);note('Status publicado por 12 horas.');return;}
   if(op==='file-send'){
     const f=values.file;if(!f?.size||f.size>2097152)throw new Error('Escolha um arquivo de até 2 MB.');
     const id=crypto.randomUUID();const raw=(await fileData(f)).split(',')[1];
     const bar=$('fileProgress');const cancel=$('cancelUpload');bar.hidden=false;cancel.hidden=false;bar.value=0;cancel.dataset.id=id;
     try{await upload({id,name:f.name,target:values.target,hours:Number(values.hours),data:raw},p=>bar.value=p);note('Arquivo enviado.');form.reset();await refresh();}
     finally{transfer=null;bar.hidden=true;cancel.hidden=true;}return;
   }
   if(op==='channel-create'){const res=await api(op,{name:values.name,private:values.private==='on'});channelId=res.id;await refresh(true);note('Frequência criada.');return;}
   if(op==='channel-report'){await api('channel-action',{channel:channelId,action:'report',...values});form.reset();note('Denúncia enviada à moderação.');return;}
   if(op==='channel-manage'){const mode=values.action;await api('channel-action',{channel:channelId,...values,action:mode.startsWith('mod-')?'moderator':mode,enabled:mode==='mod-on'});form.reset();note('Moderação atualizada.');return;}
 }finally{if(submit)submit.disabled=false;}});
});
document.addEventListener('click',e=>{const b=e.target.closest('[data-act]');if(!b)return;const a=b.dataset.act,k=b.dataset.id;
 attempt(async()=>{
   if(a.startsWith('auth-')){authForm=a.slice(5);render();return;}
   if(a.startsWith('tab-')){await go(a.slice(4));return;}
   switch(a){
     case 'pick-user':if(recording){note('Pare a gravação antes de trocar de contato.');return;}if(userId!==Number(k))resetThread();userId=Number(k);mobileDetail=true;render();await readMessages();return;
     case 'chat-back':if(recording){note('Pare a gravação antes de voltar.');return;}mobileDetail=false;render();return;
     case 'older':await readMessages({older:true});return;
     case 'record':await toggleRecording();return;
     case 'drop-voice':voiceDraft=null;drawVoice();return;
     case 'send-voice':if(voiceDraft){b.disabled=true;try{await api('message',voiceDraft);voiceDraft=null;drawVoice();await readMessages();}finally{b.disabled=false;}}return;
     case 'status':{const p=contacts().find(x=>x.id===Number(k));if(p?.status)note(p.name+': '+p.status);return;}
     case 'favorite':case 'block':{
       const p=data.contacts.find(x=>x.id===userId);if(!p)return;
       await api('contact',a==='favorite'?{target:userId,favorite:!p.favorite}:{target:userId,blocked:!p.blocked});await refresh(true);return;
     }
     case 'radio-individual':case 'radio-group':radio.release();view=a==='radio-group'?'group':'individual';if(view==='individual')radio.leave();await go('radio');return;
     case 'pick-channel':radio.release();channelId=k;render();return;
     case 'arm':await radio.enable();return;
     case 'tune':if(radio.state.channel===channelId)radio.leave();else {await radio.enable();radio.tune(channelId);}return;
     case 'mute':radio.mute();return;
     case 'channel-fav':await api('channel-action',{channel:channelId,action:'favorite',enabled:!channels.find(x=>x.id===channelId)?.favorite});await refresh(true);return;
     case 'reports':{const r=await api('channel-action',{channel:channelId,action:'reports'});if($('reportView'))$('reportView').textContent=r.reports.map(x=>fmt(x.created)+' · ID '+x.target+': '+x.note).join('\n')||'Nenhuma denúncia.';return;}
     case 'cancel-upload':transfer?.abort();await api('file-delete',{id:k});return;
     case 'file-delete':await api('file-delete',{id:k});await refresh();note('Acesso removido.');return;
     case 'direct':case 'reserved': {
       if(modeSaving||!data)return;
       const attempted=a==='direct'?'Direto':'Reservado';
       const controls=Array.from($('receiveMode')?.querySelectorAll('button')||[]);
       const result=$('receiveResult');
       modeSaving=true;
       for(const button of controls)button.disabled=true;
       if(result){result.hidden=false;result.classList.remove('error');result.textContent='Salvando…';}
       try{
         const {profile}=await api('profile',{mode:a});
         if(profile?.mode!==a)throw new Error('O servidor não confirmou a mudança.');
         if(!data)return;
         ++refSequence;
         data.profile=profile;
         for(const button of controls){
           const active=button.dataset.act===a;
           button.classList.toggle('active',active);
           button.setAttribute('aria-pressed',String(active));
         }
         const hint=$('receiveHint');
         if(hint)hint.textContent=(a==='direct'?'Quatro bipes, depois a voz.':'Quatro bipes, depois você escolhe se vai ouvir.')+' Requer áudio ativado e NEXTAPP aberto.';
         if(result)result.textContent='Modo '+attempted+' ativado.';
         else note('Modo '+attempted+' ativado.');
       }catch(e){
         if(result&&result.isConnected){result.classList.add('error');result.textContent='Não foi possível trocar o modo. '+e.message;}
         else note(e.message,true);
       }finally{modeSaving=false;for(const button of controls)button.disabled=false;}
       return;
     }
     case 'remove-photo':await api('profile',{photo:''});await refresh(true);return;
     case 'remove-status':await api('profile',{status:''});await refresh(true);return;
     case 'share':{const line='Meu NEXT ID é '+data.profile.id;if(navigator.share)await navigator.share({text:line});else if(navigator.clipboard){await navigator.clipboard.writeText(line);note('NEXT ID copiado.');}else note(line);return;}
     case 'logout':await api('logout');radio.stop();data=null;userId=0;channelId='';resetThread();render();return;
   }
 });
});
W.addEventListener('contextmenu',e=>{if(e.target.closest('#receiveMode'))e.preventDefault();});
W.addEventListener('input',e=>{
 if(e.target.id==='draft')draft=e.target.value;
 if(e.target.id==='filter'){
   search=e.target.value;
   if(tab==='folder')$('fileList').innerHTML=fileRows();
   else if(tab==='radio'&&view==='group')$('channelList').innerHTML=channelRows();
   else {
     for(const b of W.querySelectorAll('.list [data-act="pick-user"]')){const p=[...data.contacts,...data.conversations].find(x=>String(x.id)===b.dataset.id);b.hidden=!p||!match(p.name,p.id);}
   }
 }
});
$('notifications').innerHTML=icon('bell');$('notifications').onclick=()=>attempt(async()=>{unread=false;badge();await go('chat');await refresh(true);});
window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();installEvent=e;});
window.addEventListener('appinstalled',()=>{installEvent=null;$('install').hidden=true;note('NEXTAPP instalado.');});
$('install').onclick=()=>attempt(async()=>{
 if(installEvent){await installEvent.prompt();installEvent=null;return;}
 if(matchMedia('(display-mode: standalone)').matches||navigator.standalone){note('O NEXTAPP já está aberto como aplicativo.');return;}
 note(/iPhone|iPad/.test(navigator.userAgent)?'No Safari, abra Compartilhar → Adicionar à Tela de Início.':'No menu do Chrome ou Edge, abra Instalar ou Adicionar à tela inicial.');
});
if('serviceWorker' in navigator)navigator.serviceWorker.register('sw.js').catch(()=>{});
async function init(){
 try{const info=await api('info');inviteRequired=info.inviteRequired;openTest=info.openTest===true;data=await api('state');render();radio.connect();}
 catch(e){render();if(e.status!==401)note(e.message,true);}
}
init();
setInterval(()=>{if(data&&!document.hidden)void refresh();},25000);
window.addEventListener('online',()=>{if(data)void refresh();});
