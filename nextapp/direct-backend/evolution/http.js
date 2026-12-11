'use strict';
const {createHash,randomBytes,randomUUID,timingSafeEqual} = require('node:crypto');
const {readFile} = require('node:fs/promises');
const {join} = require('node:path');
const {openDb} = require('./db');
const {hashPassword,matchesPassword,validPassword} = require('../accounts');
const hash = s => createHash('sha256').update(s).digest('hex');
const HOUR = 3600000;
const DAY = 24*HOUR;
const idOf = v => /^\d{5}$/.test(String(v)) ? Number(v) : 0;
const str = (v,n) => typeof v === 'string' ? v.trim().slice(0,n) : '';
const err = (status,message) => Object.assign(new Error(message), {status});
const validMedia = (v,types,max) => typeof v==='string' && v.length<=max && types.test(v) && /^[A-Za-z0-9+/]+={0,2}$/.test(v.split(',')[1]||'');
const AUDIO=/^data:audio\/(webm|ogg|mp4|wav|mpeg);base64,/;
const PHOTO=/^data:image\/(jpeg|png|webp);base64,/;
const mime = {'html':'text/html; charset=utf-8','css':'text/css; charset=utf-8','js':'text/javascript; charset=utf-8','webmanifest':'application/manifest+json','png':'image/png'};
const assets = new Set(['index.html','ui.css','icons.js','app.js','radio.js','capture.js','manifest.webmanifest','sw.js','icon-x-192.png','icon-x-512.png']);
const cookieKey='nextapp_v11';
const openTest=process.env.NEXTAPP_V11_OPEN_TEST==='1';
const pttToneBytes=process.env.NEXTAPP_V11_PTT_TONE_MP3||'';
const pttTone=openTest&&pttToneBytes.length<=16000&&/^[A-Za-z0-9+/]+={0,2}$/.test(pttToneBytes)?Buffer.from(pttToneBytes,'base64'):null;
const hasPttTone=uid=>!!pttTone && (process.env.NEXTAPP_V11_PTT_TONE_USERS||'').split(',').some(id=>id.trim()===String(uid));
const pilotCode=openTest?'':(process.env.NEXTAPP_V11_PILOT_CODE||'');
const cookieToken=r=>r.headers.cookie?.split(';').map(x=>x.trim()).find(x=>x.startsWith(cookieKey+'='))?.split('=')[1];
function json(res,code,data,headers={}) {
 res.writeHead(code, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff', ...headers});
 res.end(JSON.stringify(data));
}
async function body(r){
 if(!/^application\/json(?:;|$)/i.test(r.headers['content-type']||'')) throw err(415,'Formato inválido.');
 if(Number(r.headers['content-length'])>2900000) throw err(413,'Arquivo fora do limite.');
 const blocks=[]; let size=0;
 for await(const b of r){ size+=b.length; if(size>2900000) { r.resume(); throw err(413,'Arquivo fora do limite.'); } blocks.push(b); }
 try {const value=JSON.parse(Buffer.concat(blocks)); if(!value||Array.isArray(value)||typeof value!=='object') throw 0; return value;} catch {throw err(400,'Pedido inválido.');}
}
async function openEvolution(storage){
 const q=await openDb(storage.pool,storage.sqlite);
 const accounts=storage.verifiedAccounts;
 const windows=new Map();
 const fileWrites=new Map(), profileWrites=new Map();
 async function serial(locks, key, fn){
   const previous=locks.get(key)||Promise.resolve();
   const work=previous.catch(()=>{}).then(fn);locks.set(key,work);
   try{return await work;}finally{if(locks.get(key)===work)locks.delete(key);}
 }
 const secure=process.env.NEXTAPP_V11_INSECURE_LOCAL === '1' ? '' : '; Secure';
 const sameOrigin=r=>!r.headers.origin || r.headers.origin === (secure?'https':'http')+'://'+r.headers.host;
 const testAccount = async uid => openTest && (await q('SELECT radio_id,password_hash FROM nx11_test_account WHERE radio_id=$1',uid))[0];
 const account = async uid => accounts && ((await q('SELECT radio_id FROM nextapp_accounts WHERE radio_id=$1', uid))[0] || await testAccount(uid));
 const me=async r=>{
   const raw=cookieToken(r);
   if (!raw || !/^[A-Za-z0-9_-]{43}$/.test(raw)) return null;
   const s=(await q('SELECT uid FROM nx11_session WHERE token=$1 AND expires>$2', hash(raw),Date.now()))[0];
   return s && await account(s.uid) ? s.uid : null;
 };
 const disconnect=(uid,token)=>api.radio?.disconnect(uid,token);
 const limit=(k,n,ms)=>{
   const now=Date.now();let entry=windows.get(k);
   if(!entry||entry.until<=now){
     if(windows.size>=12000&&!entry) throw err(429,'Tente novamente em instantes.');
     windows.set(k,entry={until:now+ms,n:0});
   }
   if(++entry.n>n) throw err(429,'Muitas tentativas. Aguarde e tente de novo.');
 };
 async function cleanup(){
   const now=Date.now();
   await q('DELETE FROM nx11_file WHERE expires<=$1',now);
   await q('DELETE FROM nx11_session WHERE expires<=$1',now);
   await q('UPDATE nx11_profile SET status=NULL,status_until=NULL WHERE status_until<=$1',now);
   if(accounts) await q('DELETE FROM nextapp_email_tokens WHERE expires_at<=now()');
   for(const [k,v] of windows) if(v.until<=now) windows.delete(k);
 }
 const interval=setInterval(()=>cleanup().catch(()=>console.error('NEXTAPP cleanup failed')),60000);interval.unref();
 const blank={bio:'',mode:'reserved',photo:null,status:null,status_until:null};
 async function profile(uid,full=false,viewer=null){
   const r=await storage.byId(uid);if(!r)return null;
   const p=(await q('SELECT name,bio,mode,photo,status,status_until FROM nx11_profile WHERE uid=$1',uid))[0]||blank;
   const result={id:r.id,name:p.name||r.name,bio:p.bio,photo:p.photo};
   if(full) result.mode=p.mode;
   if(p.status && Number(p.status_until)>Date.now() && (full || (viewer && await reciprocal(uid,viewer)))) {result.status=p.status;result.statusUntil=Number(p.status_until);}
   return result;
 }
 const blocked=async (a,b)=> (await q('SELECT 1 FROM nx11_contact WHERE blocked=1 AND ((uid=$1 AND target=$2) OR (uid=$2 AND target=$1))',a,b)).length>0;
 const allowed=async (a,b)=>a!==b && !!(await account(b)) && !await blocked(a,b);
 const reciprocal=async (receiver,sender)=> (await q('SELECT 1 FROM nx11_contact WHERE uid=$1 AND target=$2 AND blocked=0',receiver,sender)).length>0;
 const channel=async id => (await q('SELECT * FROM nx11_channel WHERE id=$1',id))[0];
 const member=async (id,uid) => (await q('SELECT * FROM nx11_member WHERE channel=$1 AND uid=$2',id,uid))[0];
 const canTune=async (c,uid)=>{
   if(!c)return false;const m=await member(c.id,uid);
   return m?.banned!==1 && (!c.private || c.owner===uid || !!m);
 };
 const api={q,me,profile,blocked,allowed,reciprocal,channel,member,canTune,origin:sameOrigin,hashToken:r=>hash(cookieToken(r)||''),stop:()=>clearInterval(interval)};
 async function processApi(r,res,op){
   if(!sameOrigin(r)) throw err(403,'Origem não autorizada.');
   const ip=process.env.NEXTAPP_TRUST_PROXY==='1' ? (r.headers['x-forwarded-for']||'').split(',').at(-1).trim()||r.socket.remoteAddress : r.socket.remoteAddress;
   if(typeof op!=='string'||!/^[a-z-]+$/.test(op)) throw err(404,'Rota não encontrada.');
   let data;
   if(op==='info' && r.method==='POST'){return {inviteRequired:!!pilotCode,openTest,accountsConfigured:!!accounts,mailConfigured:!!(process.env.NEXTAPP_MAIL_API_KEY&&process.env.NEXTAPP_MAIL_FROM)};}
   if(op==='download'||op==='download-audio'||op==='ptt-tone'){
     if(r.method!=='GET') throw err(405,'Método inválido.');
     data={id:new URL(r.url,'http://localhost').searchParams.get('id')};
   } else if(r.method==='POST'){limit('ip:'+ip,240,60000); data=await body(r);}
   else throw err(405,'Método inválido.');
   if(['register','verify','login','recover','reset'].includes(op)){
     limit('auth:'+ip,15,60000);
     if(!accounts) throw err(503,'Cadastro indisponível: banco PostgreSQL não configurado.');
     let uid=idOf(data.id);
     switch(op){
       case 'register': {
         if(openTest){
           const name=str(data.name,28);
           if(!name || !validPassword(data.password)) throw err(400,'Informe um nome e uma senha de no mínimo 12 caracteres.');
           limit('open-test-register:'+ip,8,HOUR);
           limit('open-test-register-global',60,HOUR);
           if(Number((await q('SELECT COUNT(*) AS n FROM nx11_test_account'))[0].n)>=500) throw err(503,'Limite de contas da versão de teste atingido.');
           const passwordHash=await hashPassword(data.password);
           const record=await storage.create(hash(randomBytes(32).toString('hex')),name);
           if(!record) throw err(503,'Não foi possível criar um NEXT ID.');
           await q('INSERT INTO nx11_test_account VALUES ($1,$2)',record.id,passwordHash);
           return {id:record.id,verifiedImmediately:true};
         }
         if(pilotCode && !timingSafeEqual(Buffer.from(hash(pilotCode)),Buffer.from(hash(str(data.invite,200)))))throw err(403,'Código de convite não confere.');
         if(str(data.email,254)!==data.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email) || typeof data.password!=='string' || data.password.length<12 || Buffer.byteLength(data.password)>256) throw err(400,'Informe e-mail válido e senha de 12 caracteres ou mais.');
         if(uid){
           const key=str(data.legacyKey,64);
           if(!/^[a-f0-9]{64}$/.test(key)||(await storage.byCredential(hash(key)))?.id!==uid || await account(uid)) throw err(403,'Não foi possível vincular este ID.');
         } else {
           if((await q('SELECT 1 FROM nextapp_accounts WHERE email=$1',data.email.toLowerCase())).length)throw err(409,'Se você já tem uma conta, use Entrar ou Esqueci a senha.');
           uid=(await storage.create(hash(randomBytes(32).toString('hex')),str(data.name,28)))?.id;
         }
         if(!uid || !await accounts.register(uid,data.email,data.password)) throw err(400,'Cadastro inválido.');
         return {id:uid};
       }
       case 'verify':
         if(!await accounts.verify(data.token)) throw err(400,'Código inválido, utilizado ou expirado.');
         return {};
       case 'recover':
         if(!await accounts.recover(data.email)) throw err(400,'Informe um e-mail válido.');
         return {};
       case 'reset': {
         const changed=await accounts.reset(data.token,data.password, true);
         if(!changed) throw err(400,'Código inválido ou senha curta.');
         disconnect(changed);
         return {};
       }
       case 'login': {
         const trial=uid&&await testAccount(uid);
         const authenticated=trial
           ? validPassword(data.password) && await matchesPassword(data.password,trial.password_hash)
           : await accounts.login(uid,data.password);
         if(!authenticated) throw err(401,'NEXT ID ou senha inválidos.');
         const token=randomBytes(32).toString('base64url');
         await q('INSERT INTO nx11_session VALUES ($1,$2,$3)',hash(token),uid,Date.now()+7*DAY);
         return json(res,200,{profile:await profile(uid,true)},{'Set-Cookie':cookieKey+'='+token+'; HttpOnly; SameSite=Strict; Path=/v11/; Max-Age=604800'+secure});
       }
     }
   }
   const uid=await me(r);
   if(!uid) throw err(401,'Entre com seu NEXT ID.');
   const target=idOf(data.target);
   const needTarget=async()=>{if(!await allowed(uid,target)) throw err(403,'Contato indisponível.');};
   const notify=(...ids)=>api.radio?.notify(ids);
   const now=Date.now();
   switch(op){
     case 'logout': await q('DELETE FROM nx11_session WHERE token=$1',api.hashToken(r));disconnect(uid,api.hashToken(r));return json(res,200,{ok:true},{'Set-Cookie':cookieKey+'=; HttpOnly; SameSite=Strict; Path=/v11/; Max-Age=0'+secure});
     case 'ptt-tone': {
       if(!hasPttTone(uid))throw err(404,'Toque não disponível.');
       res.writeHead(200,{'Content-Type':'audio/mpeg','Cache-Control':'private, no-store','Content-Length':pttTone.length,'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'});
       return res.end(pttTone);
     }
     case 'state': {
       const rows=await q('SELECT target,favorite,blocked FROM nx11_contact WHERE uid=$1 ORDER BY favorite DESC,target',uid);
       const contacts=[];
       for(const row of rows){
         if (row.blocked || !await blocked(uid,row.target)) {
           const cp=await profile(row.target,false,uid);
           if(cp){if(row.blocked){delete cp.status;delete cp.photo;} contacts.push({...cp,...row});}
         }
       }
       const conv=await q('SELECT sender,recipient,MAX(created) AS latest FROM nx11_message WHERE sender=$1 OR recipient=$1 GROUP BY sender,recipient ORDER BY latest DESC LIMIT 100',uid);
       const conversations=[];
       for(const candidate of [...new Set(conv.map(x=>x.sender===uid?x.recipient:x.sender))]){
         if(!await blocked(uid,candidate)) {const p=await profile(candidate,false,uid); if(p)conversations.push(p);}
       }
       return {profile:await profile(uid,true),contacts,conversations,pttTone:hasPttTone(uid)};
     }
     case 'contact': {
       if(target===uid || !await account(target)) throw err(404,'NEXT ID indisponível.');
       const exists=(await q('SELECT * FROM nx11_contact WHERE uid=$1 AND target=$2',uid,target))[0];
       if(!exists && (await q('SELECT COUNT(*) AS n FROM nx11_contact WHERE uid=$1',uid))[0].n>=100) throw err(409,'Limite de 100 contatos.');
       if(data.blocked!==true && data.blocked!==false) await needTarget();
       await q('INSERT INTO nx11_contact VALUES ($1,$2,$3,$4) ON CONFLICT(uid,target) DO UPDATE SET favorite=excluded.favorite,blocked=excluded.blocked',uid,target,typeof data.favorite==='boolean'?Number(data.favorite):exists?.favorite||0,typeof data.blocked==='boolean'?Number(data.blocked):exists?.blocked||0);
       if(data.blocked) api.radio?.endBetween(uid,target);
       notify(uid,target);return {};
     }
     case 'profile': return serial(profileWrites,uid,async()=>{
       const value=await profile(uid,true), name=str(data.name,28)||value.name;
       if(data.photo && !validMedia(data.photo,PHOTO,150000)) throw err(400,'Use JPG, PNG ou WebP de até 110 KB.');
       const bio=typeof data.bio==='string'?str(data.bio,100):value.bio;
       const mode=['direct','reserved'].includes(data.mode)?data.mode:value.mode;
       const photo=typeof data.photo==='string'?data.photo||null:value.photo;
       const status=typeof data.status==='string'?str(data.status,140)||null:value.status||null;
       const until=status?(typeof data.status==='string'?now+12*HOUR:value.statusUntil):null;
       await q('INSERT INTO nx11_profile VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(uid) DO UPDATE SET name=excluded.name,bio=excluded.bio,mode=excluded.mode,photo=excluded.photo,status=excluded.status,status_until=excluded.status_until',uid,name,bio,mode,photo,status,until);
       await storage.rename(uid,name);
       const watchers=await q('SELECT uid FROM nx11_contact WHERE target=$1 AND blocked=0 LIMIT 1000',uid);
       notify(uid,...watchers.map(x=>x.uid));return {profile:await profile(uid,true)};
     });
     case 'messages':
       await needTarget();
       return {messages:(await q('SELECT id,sender,recipient,kind,CASE WHEN kind=\'text\' THEN body ELSE NULL END AS body,created FROM nx11_message WHERE ((sender=$1 AND recipient=$2) OR (sender=$2 AND recipient=$1)) AND created<$3 ORDER BY created DESC,id DESC LIMIT 60',uid,target,Number.isSafeInteger(data.before)?data.before:now+1)).reverse()};
     case 'message': {
       await needTarget();limit('msg:'+uid,40,60000);
       const kind=data.kind==='audio'?'audio':'text';
       const value=kind==='audio'?data.body:str(data.body,2000);
       if(!value || (kind==='audio'&&!validMedia(value,AUDIO,700000))) throw err(400,'Mensagem vazia ou áudio maior que 500 KB.');
       const id=str(data.id,36);
       if(!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) throw err(400,'Identificador de mensagem inválido.');
       if(kind==='audio' && Number((await q("SELECT COALESCE(SUM(LENGTH(body)),0) AS n FROM nx11_message WHERE sender=$1 AND kind='audio'",uid))[0].n)>12000000) throw err(409,'Limite de áudio da conta atingido.');
       const inserted=await q('INSERT INTO nx11_message VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO NOTHING RETURNING id',id,uid,target,kind,value,now);
       if(!inserted.length && !(await q('SELECT id FROM nx11_message WHERE id=$1 AND sender=$2 AND recipient=$3 AND kind=$4 AND body=$5',id,uid,target,kind,value)).length) throw err(409,'Conflito ao enviar.');
       notify(uid,target);return {id};
     }
     case 'download-audio': {
       const x=(await q("SELECT sender,recipient,body FROM nx11_message WHERE id=$1 AND kind='audio' AND (sender=$2 OR recipient=$2)",str(data.id,36),uid))[0];
       if(!x||await blocked(x.sender,x.recipient))throw err(404,'Áudio indisponível.');
       const b=Buffer.from(x.body.split(',')[1],'base64');res.writeHead(200,{'Content-Type':x.body.slice(5,x.body.indexOf(';')),'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Length':b.length});res.end(b);return;
     }
     case 'files':
       return {files:await q('SELECT id,sender,recipient,name,size,expires FROM nx11_file WHERE (sender=$1 OR recipient=$1) AND expires>$2 ORDER BY expires DESC LIMIT 75',uid,now)};
     case 'file-send': return serial(fileWrites,uid,async()=>{
       await needTarget();limit('files:'+uid,8,60000);
       const name=str(data.name,120).replace(/[\x00-\x1f\x7f]/g,'');
       if(!name || typeof data.data!=='string'||data.data.length>2796204||!/^([A-Za-z0-9+/]+)={0,2}$/.test(data.data)) throw err(400,'Escolha um arquivo de até 2 MB.');
       const buf=Buffer.from(data.data,'base64');
       if(!buf.length||buf.length>2097152||buf.toString('base64')!==data.data)throw err(400,'Arquivo inválido ou acima de 2 MB.');
       const h=[1,24,72].includes(data.hours)?data.hours:24;
       const id=str(data.id,36);
       if(!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id))throw err(400,'Envio inválido.');
       const r=await q('INSERT INTO nx11_file SELECT CAST($1 AS TEXT),CAST($2 AS INTEGER),CAST($3 AS INTEGER),CAST($4 AS TEXT),CAST($5 AS TEXT),CAST($6 AS INTEGER),CAST($7 AS BIGINT) WHERE (SELECT COALESCE(SUM(size),0) FROM nx11_file WHERE sender=$2 AND expires>$8)+$6<=10485760 ON CONFLICT(id) DO NOTHING RETURNING id',id,uid,target,name,data.data,buf.length,now+h*HOUR,now);
       if(!r.length && !(await q('SELECT id FROM nx11_file WHERE id=$1 AND sender=$2 AND recipient=$3 AND name=$4 AND data=$5 AND expires>$6',id,uid,target,name,data.data,now)).length)throw err(409,'Limite de 10 MB em arquivos por conta ou envio duplicado.');
       notify(uid,target);return {id};
     });
     case 'file-delete': return serial(fileWrites,uid,async()=>{
       const list=await q('DELETE FROM nx11_file WHERE id=$1 AND sender=$2 RETURNING recipient',str(data.id,36),uid);
       if(list.length)notify(uid,list[0].recipient); return {};
     });
     case 'download': {
       const x=(await q('SELECT sender,recipient,name,data,size FROM nx11_file WHERE id=$1 AND (sender=$2 OR recipient=$2) AND expires>$3',str(data.id,36),uid,now))[0];
       if(!x||await blocked(x.sender,x.recipient)) throw err(404,'Arquivo indisponível ou expirado.');
       res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(x.name).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16)),'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Length':x.size});
       res.end(Buffer.from(x.data,'base64'));return;
     }
     case 'channels': {
       const rows=await q('SELECT c.id,c.name,c.owner,c.private,m.favorite,m.moderator FROM nx11_channel c LEFT JOIN nx11_member m ON m.channel=c.id AND m.uid=$1 WHERE COALESCE(m.banned,0)=0 AND (c.private=0 OR c.owner=$1 OR m.uid=$1) ORDER BY COALESCE(m.favorite,0) DESC,c.name LIMIT 200',uid);
       return {channels:rows.map(c=>({...c,count:api.radio?.count(c.id)||0}))};
     }
     case 'channel-create': {
       limit('channel:'+uid,4,3600000);
       const name=str(data.name,56);
       if(!name)throw err(400,'Informe o nome.');
       const id=randomBytes(4).toString('hex').toUpperCase();
       await q('INSERT INTO nx11_channel VALUES ($1,$2,$3,$4)',id,uid,name,data.private===true?1:0);
       return {id};
     }
     case 'channel-action': {
       const c=await channel(str(data.channel,8));
       if(!c||!await canTune(c,uid))throw err(404,'Frequência indisponível.');
       const mode=data.action;
       const m=await member(c.id,uid);
       const manage=c.owner===uid||m?.moderator===1;
       if(mode==='favorite') {
         await q('INSERT INTO nx11_member(channel,uid,favorite) VALUES ($1,$2,$3) ON CONFLICT(channel,uid) DO UPDATE SET favorite=excluded.favorite',c.id,uid,data.enabled?1:0);
       } else if(mode==='report'){
         limit('report:'+uid,10,3600000);
         if(!await account(target)||!str(data.note,500)||!api.radio?.hasUser(c.id,uid))throw err(400,'Informe o ID e o motivo enquanto estiver sintonizado.');
         await q('INSERT INTO nx11_report VALUES ($1,$2,$3,$4,$5,$6)',randomUUID(),c.id,uid,target,str(data.note,500),now);
       } else if(mode==='reports'){
         if(!manage)throw err(403,'Restrito à moderação.');
         return {reports:await q('SELECT id,target,note,created FROM nx11_report WHERE channel=$1 ORDER BY created DESC LIMIT 50',c.id)};
       } else {
         if(!['invite','ban','moderator'].includes(mode)||!manage||!(await account(target))||target===c.owner||(mode==='moderator'&&c.owner!==uid))throw err(403,'Ação de moderação não autorizada.');
         if(mode==='moderator'&&!await canTune(c,target))throw err(400,'Convide este participante antes.');
         if(mode==='invite'&&await blocked(uid,target))throw err(403,'Participante indisponível.');
         if(mode==='ban'&&c.owner!==uid&&(await member(c.id,target))?.moderator)throw err(403,'Apenas o dono pode bloquear outro moderador.');
         if(mode==='moderator') await q('INSERT INTO nx11_member(channel,uid,moderator) VALUES ($1,$2,$3) ON CONFLICT(channel,uid) DO UPDATE SET moderator=excluded.moderator',c.id,target,data.enabled?1:0);
         else await q('INSERT INTO nx11_member(channel,uid,banned) VALUES ($1,$2,$3) ON CONFLICT(channel,uid) DO UPDATE SET banned=excluded.banned',c.id,target,mode==='ban'?1:0);
         if(mode==='ban')api.radio?.eject(c.id,target);
         notify(target);
       }
       return {};
     }
     default:throw err(404,'Rota não encontrada.');
   }
 }
 api.handle=async(r,res)=>{
   try{
     const path=new URL(r.url,'http://localhost').pathname;
     if(path==='/v11'){res.writeHead(308,{Location:'/v11/'});return res.end();}
     if(path.startsWith('/v11/api/')){
       const result=await processApi(r,res,path.slice(9));
       if(!res.writableEnded)json(res,200,{ok:true,...result});
       return;
     }
     const name=path.slice(5)||'index.html';
     if(!assets.has(name)||!['GET','HEAD'].includes(r.method))throw err(404,'Página não encontrada.');
     const buffer=await readFile(join(__dirname,'public',name));
     res.writeHead(200,{'Content-Type':mime[name.split('.').at(-1)],'Cache-Control':'no-cache',
       'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Permissions-Policy':'microphone=(self), camera=(), geolocation=()',
       'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' wss: ws:; media-src 'self' blob: data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"});
     res.end(r.method==='HEAD'?undefined:buffer);
   }catch(e){if(!e.status)console.error('NEXTAPP V1.1 operation unavailable');if(!res.headersSent)json(res,e.status||503,{error:e.status?e.message:'Serviço indisponível. Tente novamente.'});else res.end();}
 };
 return api;
}
module.exports={openEvolution};
