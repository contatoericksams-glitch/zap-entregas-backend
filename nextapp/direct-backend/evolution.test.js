'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,randomBytes}=require('node:crypto');
const {once}=require('node:events');
const {WebSocket}=require('ws');
const {start}=require('./server');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const db=process.env.NEXTAPP_TEST_DATABASE_URL;

test('V1.1: contas, sessões, contatos, conversas, arquivos, canais, PTT e PWA', {skip:!db,timeout:60000},async t=>{
 process.env.DATABASE_URL=db;process.env.NEXTAPP_V11_INSECURE_LOCAL='1';process.env.NEXTAPP_TRUST_PROXY='1';
 const mail=[];const sockets=[];
 const {server,storage,evolution}=await start({port:0,host:'127.0.0.1',deliverEmail:async x=>{mail.push(x);}});
 const base='http://127.0.0.1:'+server.address().port+'/v11/';
 t.after(async()=>{for(const ws of sockets)ws.terminate();evolution.stop();server.closeAllConnections();await new Promise(r=>server.close(r));await storage.pool.end();});
 const pass='Correct-horse-'+randomUUID();
 const raw=async(op,x={},who)=>fetch(base+'api/'+op,{method:'POST',headers:{'Content-Type':'application/json','X-Forwarded-For':'127.0.0.'+(x.email?2:x.token?3:x.id?4:5),...(who?{Cookie:who.cookie}:{})},body:JSON.stringify(x)});
 const op=async(name,x={},who,code=200)=>{
   const r=await raw(name,x,who);const data=await r.json();assert.equal(r.status,code,name+': '+JSON.stringify(data));return data;
 };
 if(process.env.NEXTAPP_V11_OPEN_TEST==='1'){
   const info=await op('info');
   assert.equal(info.openTest,true);
   assert.equal(info.inviteRequired,false);
   await op('register',{name:'Teste',password:'curta'},null,400);
   const {id,verifiedImmediately}=await op('register',{name:'Teste imediato',password:pass});
   assert.equal(verifiedImmediately,true);
   assert.equal(mail.length,0);
   const trial=await storage.pool.query('SELECT radio_id FROM nx11_test_account WHERE radio_id=$1',[id]);
   assert.equal(trial.rowCount,1);
   const official=await storage.pool.query('SELECT radio_id FROM nextapp_accounts WHERE radio_id=$1',[id]);
   assert.equal(official.rowCount,0);
   await op('login',{id,password:'Senha-incorreta-123'},null,401);
   const login=await raw('login',{id,password:pass});
   assert.equal(login.status,200);
   const cookie=login.headers.get('set-cookie').split(';')[0];
   assert.equal((await op('state',{},{cookie})).profile.id,id);
   const tone=who=>fetch(base+'api/ptt-tone',{headers:who?{Cookie:who}:{}});
   assert.equal((await tone()).status,401);
   assert.equal((await tone(cookie)).status,404);
   if(process.env.NEXTAPP_V11_PTT_TONE_MP3){
     process.env.NEXTAPP_V11_PTT_TONE_USERS=String(id);
     assert.equal((await op('state',{},{cookie})).pttTone,true);
     const clip=await tone(cookie);assert.equal(clip.status,200);
     assert.equal(clip.headers.get('content-type'),'audio/mpeg');
     assert.match(clip.headers.get('cache-control'),/private, no-store/);
     assert.deepEqual(Buffer.from(await clip.arrayBuffer()),Buffer.from(process.env.NEXTAPP_V11_PTT_TONE_MP3,'base64'));
     delete process.env.NEXTAPP_V11_PTT_TONE_USERS;
   }
   assert.equal((await op('profile',{mode:'direct'},{cookie})).profile.mode,'direct');
   const nextLogin=await raw('login',{id,password:pass});
   assert.equal(nextLogin.status,200);
   const nextCookie=nextLogin.headers.get('set-cookie').split(';')[0];
   assert.equal((await op('state',{},{cookie:nextCookie})).profile.mode,'direct');
   assert.equal((await op('profile',{mode:'reserved'},{cookie:nextCookie})).profile.mode,'reserved');
   assert.equal((await op('state',{},{cookie})).profile.mode,'reserved');
   await op('logout',{},{cookie});
   await op('state',{},{cookie},401);
   return;
 }
 const make=async name=>{
   const email=randomUUID()+'@example.test';const {id}=await op('register',{name,email,password:pass});
   await op('login',{id,password:pass},null,401);
   const token=mail.find(x=>x.email===email&&x.purpose==='verify').token;
   await op('verify',{token});await op('verify',{token},null,400);
   const r=await raw('login',{id,password:pass});assert.equal(r.status,200);const cookie=r.headers.get('set-cookie').split(';')[0];
   return {id,email,cookie};
 };
 const a=await make('Alice'), b=await make('Breno'), c=await make('Cris');
 const a2=await raw('login',{id:a.id,password:pass});a2.cookie=a2.headers.get('set-cookie').split(';')[0];
 assert.equal((await op('state',{},a2)).profile.id,a.id);
 await op('contact',{target:b.id},a);await op('contact',{target:a.id},b);
 await op('contact',{target:b.id,favorite:true},a);
 assert.equal((await op('state',{},a2)).contacts[0].favorite,1);
 const mid=randomUUID();await op('message',{target:b.id,id:mid,body:'Olá, Breno!'},a);
 await op('message',{target:b.id,id:mid,body:'Olá, Breno!'},a);
 assert.deepEqual((await op('messages',{target:a.id},b)).messages.map(x=>x.body),['Olá, Breno!']);
 assert.deepEqual((await op('messages',{target:a.id},c)).messages,[]);
 const audio=randomUUID(), bytes=Buffer.from([82,73,70,70,44,0,0,0]);
 await op('message',{target:b.id,id:audio,kind:'audio',body:'data:audio/wav;base64,'+bytes.toString('base64')},a);
 const audioRes=await fetch(base+'api/download-audio?id='+audio,{headers:{Cookie:b.cookie}});
 assert.deepEqual(Buffer.from(await audioRes.arrayBuffer()),bytes);
 assert.equal((await fetch(base+'api/download-audio?id='+audio,{headers:{Cookie:c.cookie}})).status,404);
 const fid=randomUUID();
 await op('file-send',{target:b.id,id:fid,name:'arquivo.txt',data:Buffer.from('real bytes').toString('base64'),hours:1},a);
 const download=who=>fetch(base+'api/download?id='+fid,{headers:{Cookie:who.cookie}});
 assert.equal(await (await download(b)).text(),'real bytes');assert.equal((await download(c)).status,404);
 await storage.pool.query('UPDATE nx11_file SET expires=0 WHERE id=$1',[fid]);assert.equal((await download(b)).status,404);
 await op('profile',{status:'Disponível',bio:'Conexão direta'},b);
 const stat=(await op('state',{},a)).contacts[0];
 assert.equal(stat.status,'Disponível');assert.ok(Math.abs(stat.statusUntil-Date.now()-43200000)<3000);
 await storage.pool.query('UPDATE nx11_profile SET status_until=0 WHERE uid=$1',[b.id]);assert.equal((await op('state',{},a)).contacts[0].status,undefined);
 assert.equal((await op('state',{},a)).contacts[0].bio,'Conexão direta');

 async function socket(user){
   const ws=new WebSocket(base.replace(/^http/,'ws')+'radio',{headers:{Cookie:user.cookie}});
   sockets.push(ws);
   const received=[],pcm=[];
   ws.on('message',(d,binary)=>binary?pcm.push(d):received.push(JSON.parse(d)));
   const wait=async kind=>{for(let i=0;i<120;i++){const idx=received.findIndex(x=>x.type===kind);if(idx>=0)return received.splice(idx,1)[0];await sleep(20);}assert.fail('Missing '+kind+': '+JSON.stringify(received));};
   await once(ws,'open');await wait('connected');
   const send=(type,p={})=>ws.send(JSON.stringify({type,...p}));
   send('arm',{enabled:true});assert.equal((await wait('armed')).enabled,true);return {ws,received,pcm,wait,send};
 }
 const aa=await socket(a), cc=await socket(c), aaa=await socket(a2);
 let bb;
 const assertRadioReason=async (sequence,pattern)=>{
   await sleep(265);
   aa.send('talk',{target:b.id,sequence});
   const m=await aa.wait('radio-error');
   assert.equal(m.sequence,sequence);assert.match(m.reason,pattern);
 };
 await assertRadioReason(10,/desconectado/);
 bb=await socket(b);
 bb.send('arm',{enabled:false});assert.equal((await bb.wait('armed')).enabled,false);
 await op('profile',{mode:'direct'},b);
 await sleep(265);
 aa.send('talk',{target:b.id,sequence:11});
 await aa.wait('waiting');
 const noAudio=await bb.wait('incoming');assert.equal(noAudio.mode,'reserved');
 bb.send('accept',{call:noAudio.call});await sleep(60);
 assert.equal(aa.received.some(x=>x.type==='granted'),false);
 bb.send('arm',{enabled:true});assert.equal((await bb.wait('armed')).enabled,true);
 bb.send('accept',{call:noAudio.call});await aa.wait('granted');await bb.wait('receiving');
 aa.send('release',{sequence:11});await aa.wait('end');await bb.wait('end');
 await op('profile',{mode:'reserved'},b);
 await sleep(265);
 const sample=Buffer.alloc(640,63);
 aa.send('talk',{target:b.id,sequence:1});await aa.wait('waiting');
 const first=await bb.wait('incoming');assert.equal(first.mode,'reserved');
 aa.ws.send(sample);await sleep(70);assert.equal(bb.pcm.length,0);
 bb.send('ready',{call:first.call});await sleep(70);assert.equal(aa.received.some(x=>x.type==='granted'),false);
 bb.send('accept',{call:first.call});await aa.wait('granted');await bb.wait('receiving');
 aa.ws.send(sample);await sleep(70);assert.deepEqual(bb.pcm,[sample]);assert.equal(cc.pcm.length,0);
 aa.send('release',{sequence:1});await bb.wait('end');
 await op('profile',{mode:'direct'},b);await sleep(250);
 aa.send('talk',{target:b.id,sequence:2});await aa.wait('waiting');
 const second=await bb.wait('incoming');assert.equal(second.mode,'direct');
 bb.send('ready',{call:second.call});await aa.wait('granted');
 aa.send('release',{sequence:2});await bb.wait('end');

 const group=(await op('channel-create',{name:'Equipe de verificação',private:true},a)).id;
 cc.send('tune',{channel:group});await cc.wait('radio-error');
 for(const person of [b,c])await op('channel-action',{channel:group,action:'invite',target:person.id},a);
 bb.send('tune',{channel:group});await bb.wait('tuned');
 await assertRadioReason(12,/Contato em uma frequência/);
 bb.send('leave');await bb.wait('left');
 for(const p of [aa,bb,cc]){p.send('tune',{channel:group});await p.wait('tuned');}
 const caption=(await op('channels',{},a)).channels.find(x=>x.id===group);assert.equal(caption.count,3);
 await sleep(250);aa.send('talk',{channel:group,sequence:3});await aa.wait('granted');
 bb.send('talk',{channel:group,sequence:1});await bb.wait('radio-error');
 aa.ws.send(sample);await sleep(70);assert.equal(bb.pcm.length,2);assert.equal(cc.pcm.length,1);
 await op('channel-action',{channel:group,action:'report',target:a.id,note:'Relato durante o teste'},c);
 assert.equal((await op('channel-action',{channel:group,action:'reports'},a)).reports.length,1);
 await op('channel-action',{channel:group,action:'ban',target:c.id},a);await cc.wait('left');
 aa.ws.send(sample);await sleep(70);assert.equal(cc.pcm.length,1);
 aa.send('release',{sequence:3});await aa.wait('end');
 await op('contact',{target:b.id,blocked:true},a);
 await op('message',{target:a.id,id:randomUUID(),body:'Não chega'},b,403);
 assert.equal((await fetch(base+'api/download-audio?id='+audio,{headers:{Cookie:b.cookie}})).status,404);

 if(process.env.NEXTAPP_BROWSER_TEST_MODULE){
   const {chromium}=require(process.env.NEXTAPP_BROWSER_TEST_MODULE);
   const browser=await chromium.launch({executablePath:process.env.NEXTAPP_CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
   try{
     const errors=[];
     const mobile=await browser.newContext({viewport:{width:393,height:852},permissions:['microphone']});
     const desktop=await browser.newContext({viewport:{width:1440,height:900},permissions:['microphone']});
     const pa=await mobile.newPage(), pb=await desktop.newPage();
     for(const p of [pa,pb])p.on('pageerror',e=>errors.push(e.message));
     const login=async(p,id)=>{
       await p.goto(base);await p.getByLabel('NEXT ID',{exact:true}).fill(String(id));
       await p.getByLabel('Senha',{exact:true}).fill(pass);await p.locator('form').getByRole('button',{name:'Entrar',exact:true}).click();
       await p.getByRole('navigation').waitFor();
     };
     await op('contact',{target:b.id,blocked:false},a);
     await Promise.all([login(pa,a.id),login(pb,b.id)]);
     await pa.locator('.list .item').filter({hasText:'Breno'}).click();
     await pb.locator('.list .item').filter({hasText:'Alice'}).click();
     await pa.getByRole('textbox',{name:'Mensagem'}).fill('Mensagem real em duas janelas');
     await pa.getByRole('button',{name:'Enviar mensagem'}).click();
     await pb.getByText('Mensagem real em duas janelas',{exact:false}).waitFor();
     await pa.getByRole('button',{name:'Gravar áudio'}).click();await pa.getByText('Gravando…',{exact:false}).waitFor();
     await sleep(400);await pa.getByRole('button',{name:'Parar gravação'}).click();
     await pa.getByRole('button',{name:'Enviar áudio'}).click();
     await pb.locator('#history audio').nth(1).waitFor();
     await pb.locator('#history audio').last().evaluate(el=>el.play());
     assert.equal(await pa.evaluate(()=>document.documentElement.scrollWidth),393);
     assert.equal((await pa.evaluate(async()=>await (await navigator.serviceWorker.ready).scope)),base);
     assert.equal(await pa.getByRole('button',{name:'Ativar áudio',exact:true}).count(),0);
     // A pre-authenticated page receiving a call before its first tap.
     assert.equal(await pb.locator('.workspace').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length),2);
     if(process.env.NEXTAPP_TEST_SCREENSHOTS)await pb.screenshot({path:process.env.NEXTAPP_TEST_SCREENSHOTS+'/nextapp-desktop.png'});
     await desktop.close();const closed=once(bb.ws,'close');bb.ws.close();await closed;
     const fresh=await browser.newContext({viewport:{width:393,height:852}});
     const [cookieName,...cookieValue]=b.cookie.split('=');
     await fresh.addCookies([{name:cookieName,value:cookieValue.join('='),url:base}]);
     const receiverPage=await fresh.newPage();
     const connected=receiverPage.waitForEvent('websocket');
     await receiverPage.goto(base);await receiverPage.getByRole('navigation').waitFor();
     await connected;await sleep(275);
     aa.send('leave');await aa.wait('left');
     aa.send('talk',{target:b.id,sequence:21});await aa.wait('waiting');
     await receiverPage.getByRole('region',{name:'Chamada de rádio'}).getByText('Alice está chamando pelo rádio.').waitFor();
     await receiverPage.getByRole('button',{name:'Ouvir chamada'}).click();
     await aa.wait('granted');
     aa.ws.send(sample);aa.send('release',{sequence:21});await aa.wait('end');
     await fresh.close();
     const cdp=await mobile.newCDPSession(pa);const manifest=await cdp.send('Page.getAppManifest');assert.equal(manifest.errors.filter(x=>x.critical).length,0);
     if(process.env.NEXTAPP_TEST_SCREENSHOTS){
       await pa.screenshot({path:process.env.NEXTAPP_TEST_SCREENSHOTS+'/nextapp-mobile.png'});
     }
     await pa.getByRole('button',{name:'Arquivos Rápidos',exact:true}).click();await pa.getByRole('heading',{name:'Enviar arquivo'}).waitFor();
     await pa.getByRole('button',{name:'Perfil',exact:true}).click();await pa.getByRole('heading',{name:'Recepção de rádio'}).waitFor();
     assert.deepEqual(errors,[]);
   }finally{await browser.close();}
 }

 await op('recover',{email:a.email});
 const recovery=mail.find(x=>x.email===a.email&&x.purpose==='reset').token;
 await op('reset',{token:recovery,password:'New-'+randomUUID()});
 await op('state',{},a,401);await op('state',{},a2,401);
 await op('login',{id:a.id,password:pass},null,401);
 await op('logout',{},b);await op('state',{},b,401);
 assert.equal((await fetch(base+'manifest.webmanifest')).status,200);
 assert.equal((await fetch(base+'api/state',{method:'POST',headers:{Origin:'https://another.invalid','Content-Type':'application/json'},body:'{}'})).status,403);
});
