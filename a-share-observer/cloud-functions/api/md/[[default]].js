import {getStore} from '@edgeone/pages-blob';
import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
const JSONTYPE='application/json; charset=utf-8';
const BASE='/api/md/';
const KEYS=['anniu.actions.20261224.v2','anniu.actions.20261224.v2.layout','anniu.actions.20261224.v2.directions.v5','MarketDesk.displayTheme'];
const sha=x=>createHash('sha256').update(x).digest('hex');
const mac=(s,x)=>createHmac('sha256',s).update(x).digest('hex');
const eq=(a,b)=>typeof a==='string'&&typeof b==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const rnd=()=>randomBytes(24).toString('hex');
const safe=x=>JSON.stringify(x).replace(/</g,'\\u003c').replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
const headers={'Cache-Control':'private, no-store, max-age=0, must-revalidate','Pragma':'no-cache','Vary':'Cookie, Authorization','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow, noarchive','X-Frame-Options':'DENY'};
function resp(body,status=200,type=JSONTYPE,extra={}){return new Response(type===JSONTYPE?JSON.stringify(body):body,{status,headers:{...headers,'Content-Type':type,...extra}})}
const json=async r=>{const n=Number(r.headers.get('content-length')||0);if(n>1048576)throw Error('too large');const t=await r.text();if(t.length>1048576)throw Error('too large');return JSON.parse(t)};
const get=(s,k,type='json')=>s.get(k,{type,consistency:'strong'});
const fileOK=n=>/^(index\.html|guide\.html|(?:quotes|cycle)-\d{2}\.bin)$/.test(n);
const relOK=r=>/^r[0-9]{8}-[a-f0-9]{12}$/.test(r);
const blank=()=>resp({ok:false},401);
const storeAuth=()=>getStore({name:'md-auth-v1',consistency:'strong'});
const storeData=()=>getStore({name:'md-release-v1',consistency:'strong'});
const storePrefs=()=>getStore({name:'md-prefs-v1',consistency:'strong'});
const config=ctx=>{let v=ctx.env?.MD_CONFIG??process.env.MD_CONFIG;try{const c=typeof v==='string'?JSON.parse(v):null;if(c?.secret?.length>=64&&c?.admin?.length>=64)return c}catch{}return null};
const cookie=(v,age)=>'md_session='+v+'; Path=/api/md/; Max-Age='+age+'; Secure; HttpOnly; SameSite=Strict';
function session(c,request,users){try{const ck=(request.headers.get('cookie')||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('md_session='));if(!ck)return null;const [p,s]=ck.slice(11).split('.');if(!eq(s,mac(c.secret,p)))return null;const a=JSON.parse(Buffer.from(p,'base64url').toString('utf8'));const user=users.find(x=>x.id===a.uid);if(!user||a.ver!==user.ver||!Number.isSafeInteger(a.exp)||a.exp<Date.now()||!/^([0-9a-f]{48})$/.test(a.sid))return null;return a}catch{return null}}
function sign(c,u){const a={uid:u.id,ver:u.ver,sid:rnd(),exp:Date.now()+7*86400000};const p=Buffer.from(JSON.stringify(a)).toString('base64url');return p+'.'+mac(c.secret,p)}
function originOK(req){const o=req.headers.get('origin');return !o||o==='https://www.aniu999.com'||o===new URL(req.url).origin}
const validUser=u=>u&&typeof u.id==='string'&&/^[0-9a-f]{48}$/.test(u.id)&&typeof u.hash==='string'&&typeof u.ver==='string';
const localRates=new Map();
async function rate(ctx,c){
 const slot=Math.floor(Date.now()/900000);const ip=String(ctx.clientIp||'unknown');const key='attempt/'+slot+'/'+mac(c.secret,ip).slice(0,32);
 const global='attempt/'+slot+'/global';
 const a=storeAuth();const keys=[key,global],limits=[8,60];
 for(let i=0;i<2;i++){
  let now=localRates.get(keys[i])||0;
  const remote=await get(a,keys[i]);now=Math.max(now,Number(remote||0));
  if(now>=limits[i])return false;
  localRates.set(keys[i],now+1);await a.setJSON(keys[i],now+1);
 }
 if(localRates.size>2000)localRates.clear();return true
}
async function allUsers(){const u=await get(storeAuth(),'users');return Array.isArray(u)?u.filter(validUser):[]}
function storageScript(release,sess,values){return '<script>window.MD_RELEASE='+safe(release)+';window.MD_SESSION='+safe(sess.sid)+';window.MD_STORAGE=(()=>{const values='+safe(values)+';let queue=Promise.resolve();return {getItem:k=>Object.hasOwn(values,k)?values[k]:null,setItem:(k,v)=>{v=String(v);if(k==="MarketDesk.displayTheme"&&values[k]===v)return;values[k]=v;queue=queue.catch(()=>{}).then(async()=>{const r=await fetch("/api/md/prefs",{method:"POST",headers:{"Content-Type":"application/json","X-MD-Session":window.MD_SESSION},body:JSON.stringify({key:k,value:v}),keepalive:v.length<48000,cache:"no-store"});if(!r.ok)throw Error("save failed")}).catch(()=>{if(k==="MarketDesk.displayTheme"&&values[k]===v)delete values[k];document.getElementById("toast")?.removeAttribute("hidden");const t=document.getElementById("toast");if(t)t.textContent="保存失败，请重新进入或先导出收藏。";});}}})();window.MD_LOGOUT=async()=>{await fetch("/api/md/logout",{method:"POST",headers:{"X-MD-Session":window.MD_SESSION}});location.assign("/")};</script>'}
// Share only an in-flight immutable release read, never a user, a rendered page or a preference.
const manifests = new Map();
function loadManifest(s,release){
 if(manifests.has(release))return manifests.get(release);
 const job=Promise.resolve(get(s,release+'/manifest')).finally(()=>manifests.delete(release));
 manifests.set(release,job);
 return job;
}

const privateBootstrap=String.raw`// Private view only. The browser receives this configuration after live authorization.
((cfg) => {
  'use strict';
  const nativeFetch = window.fetch.bind(window);
  const path = '/api/md/assets/' + cfg.release + '/';
  const prefix = 'md-quotes-v1-';
  const name = prefix + cfg.scope + '-' + cfg.release;
  const entries = Object.entries(cfg.files);
  const report = {local:0, network:0, bytes:0, checked:0, total:entries.length};
  let stopped = false, lastData = 0, bucket, key, restoreLogin = null;
  const stoppedBy = signal => { if (signal?.aborted) throw signal.reason || new DOMException('Aborted','AbortError'); };
  try {
    localStorage.setItem('md.continue','1');
    const at = Number(sessionStorage.getItem('md.entered'));
    sessionStorage.removeItem('md.entered');
    if (at && performance.timeOrigin>=at && performance.timeOrigin-at<120000) restoreLogin=performance.timeOrigin-at;
  } catch {}
  const initialLogout = window.MD_LOGOUT;
  window.MD_LOGOUT = async () => {
    stopped=true;
    try { localStorage.removeItem('md.continue'); } catch {}
    try { window.caches.delete(name).catch(()=>{}); } catch {}
    return initialLogout();
  };
  const fromHex = value => Uint8Array.from(value.match(/../g), b=>parseInt(b,16));
  const enc = new TextEncoder();
  const setup = (async()=>{
    if (!window.isSecureContext || !window.crypto?.subtle || !window.caches || !entries.length) return;
    const raw=fromHex(cfg.key);
    cfg.key=null;
    key=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt']);
    raw.fill(0);
    bucket=await caches.open(name);
    if(stopped){await caches.delete(name);bucket=null;return;}
    // Bound storage to one snapshot per profile. Never touch other apps' caches.
    for(const prev of await caches.keys()){
      if(prev.startsWith(prefix)&&prev!==name) await caches.delete(prev);
    }
  })().catch(()=>{});
  function deadline(job,ms) {
    let timer;
    return Promise.race([job,new Promise(done=>{timer=setTimeout(done,ms)})]).finally(()=>clearTimeout(timer));
  }
  const ready=deadline(setup,1200);
  async function matches(bytes, expected) {
    if(bytes.byteLength!==expected.size) return false;
    const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
    return fromHex(expected.sha).every((b,i)=>b===digest[i]);
  }
  async function put(slot,bytes,aad) {
    if(!bucket||!key||stopped)return;
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const data=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},key,bytes);
    if(stopped)return;
    await bucket.put(slot,new Response(new Blob([iv,data])));
    if(stopped)await bucket.delete(slot);
  }
  async function read(slot,aad,meta) {
    if(!bucket||!key||stopped)return;
    const res=await bucket.match(slot);
    if(!res)return;
    const bytes=new Uint8Array(await res.arrayBuffer());
    if(bytes.length!==meta.size+28)return;
    const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.subarray(0,12),additionalData:aad},key,bytes.subarray(12));
    if(await matches(plain,meta))return plain;
  }
  function show(n) {
    lastData=performance.now();
    const splash=document.getElementById('rSplash');
    if(!splash)return;
    const text=Array.from(splash.childNodes).find(x=>x.nodeType===3&&x.nodeValue.trim());
    if(text)text.nodeValue=n<report.total?'读取收盘数据  '+n+' / '+report.total:'校验行情与生成大盘';
  }
  async function chunk(input,options,file,meta,signal) {
    await ready;
    stoppedBy(signal);
    const slot=new URL('/_desk_cache/'+cfg.release+'/'+file+'/'+meta.sha,location.origin).href;
    const aad=enc.encode(slot);
    const bytes=await deadline(read(slot,aad,meta).catch(()=>null),4000);
    stoppedBy(signal);
    if(stopped)throw new DOMException('Signed out','AbortError');
    let body=bytes;
    if(body) {
      report.local++;
    }else{
      const response=await nativeFetch(input,options);
      if(!response.ok||response.status!==200)return response;
      body=await response.arrayBuffer();
      stoppedBy(signal);
      if(!await matches(body,meta))throw new Error('行情分块校验失败，请刷新重试');
      report.network++;
      report.bytes+=body.byteLength;
      put(slot,body,aad).catch(()=>{});
    }
    if(stopped)throw new DOMException('Signed out','AbortError');
    show(++report.checked);
    return new Response(body,{headers:{'Content-Type':'application/octet-stream','Content-Length':String(body.byteLength),'Cache-Control':'private, no-store'}});
  }
  if (entries.length && window.crypto?.subtle) window.fetch=function(input,options){
    const req=input instanceof Request?input:null;
    let url;
    try { url=new URL(req?req.url:input,location.href); } catch {return nativeFetch(input,options);}
    const method=options?.method||req?.method||'GET';
    if(method!=='GET'||url.origin!==location.origin||!url.pathname.startsWith(path)||
       (options?.credentials||req?.credentials)==='omit'||options?.integrity||req?.integrity||
       new Headers(options?.headers||req?.headers).has('Range'))return nativeFetch(input,options);
    const file=url.pathname.slice(path.length);
    if(!Object.hasOwn(cfg.files,file))return nativeFetch(input,options);
    return chunk(input,options,file,cfg.files[file],options?.signal||req?.signal);
  };
  function display() {
    const el=document.querySelector('.headtools .demo');
    if(!el||!document.querySelector('#rGrid tbody tr')||document.getElementById('rSplash'))return false;
    const nav=performance.getEntriesByType('navigation')[0], end=performance.now();
    const sec=ms=>(ms/1000).toFixed(2)+' 秒';
    const details=['打开到行情可见 '+sec(end)];
    if(restoreLogin!==null)details.push('提交到页面跳转 '+sec(restoreLogin));
    if(nav)details.push('页面首字节 '+sec(nav.responseStart));
    if(lastData)details.push('最后一块就绪 '+sec(lastData),'随后处理 '+sec(Math.max(0,end-lastData)));
    details.push('本地复用 '+report.local+' 块，网络读取 '+report.network+' 块（'+(report.bytes/1e6).toFixed(1)+' MB）');
    el.title=details.join('\n');
    el.style.cursor='help';
    return true;
  }
  function check(){
    if(display())return;
    const probe=new MutationObserver(()=>{if(display())probe.disconnect();});
    probe.observe(document.body,{subtree:true,childList:true});
    setTimeout(()=>probe.disconnect(),90000);
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',check,{once:true});else check();
})`;

function indexTransform(html,rel,sess,values,manifest,c) {
 if(typeof html!=='string'||!html.includes('<!--MD_SESSION-->'))throw Error('bad view');
 const files={};
 for(const [file,item] of Object.entries(manifest||{})){
  if(fileOK(file)&&file.endsWith('.bin')&&Number.isSafeInteger(item?.size)&&item.size>0&&item.size<=2300000&&/^[a-f0-9]{64}$/.test(item.sha))files[file]={sha:item.sha,size:item.size};
 }
 // This domain-separated cache secret never authenticates any request. Do not persist it.
 const scope=mac(c.secret,'desk-cache/id/v1/'+sess.uid+'/'+sess.ver).slice(0,24);
 const key=mac(c.secret,'desk-cache/key/v1/'+sess.uid+'/'+sess.ver+'/'+rel);
 const cfg=safe({release:rel,scope,key,files});
 const bootstrap='<script>'+privateBootstrap+'('+cfg+');document.currentScript?.remove();</script>';
 const scripts=storageScript(rel,sess,values)+bootstrap;
 return html.replace('<!--MD_SESSION-->',()=>scripts)
   .replace('</button></div>\n</div></header>','</button><button class="border" type="button" onclick="window.MD_LOGOUT()" title="退出">退出</button></div>\n</div></header>');
}
async function loadViewData(s) {
 const current=await get(s,'current');
 const rel=current?.release;
 if(!relOK(rel))return null;
 const [html,manifest]=await Promise.all([get(s,rel+'/index.html','text'),loadManifest(s,rel).catch(()=>null)]);
 return {rel,html,manifest};
}
async function loadSettings(sess) {
 const ps=storePrefs(),values={};
 await Promise.all(KEYS.map(async k=>{const v=await get(ps,sess.uid+'/'+k);if(typeof v==='string')values[k]=v}));
 return values;
}
function contentName(n){return n.endsWith('.html')?'text/html; charset=UTF-8':'application/octet-stream'}
async function handle(ctx,c){
 const req=ctx.request,url=new URL(req.url),p=url.pathname.slice(BASE.length).split('/'),method=req.method;
 if(!url.pathname.startsWith(BASE)||p.some(k=>!k||k.includes('%')))return resp({ok:false},404);
 const admin=eq(req.headers.get('authorization')||'', 'Bearer '+c.admin);
 if(p[0]==='admin'){
  if(!admin)return blank();
  if(p.length===2&&p[1]==='users'&&method==='POST'){
   const {name,code,id}=await json(req);if(typeof name!=='string'||name.length>64||typeof code!=='string'||code.length<4||code.length>40)return resp({ok:false},400);
   const users=await allUsers(),h=mac(c.secret,'code:'+code.trim());if(users.some(u=>eq(u.hash,h)&&u.id!==id))return resp({ok:false,reason:'duplicate'},409);
   const existing=id&&users.find(u=>u.id===id);if(id&&!existing)return resp({ok:false},404);
   const row={name,id:existing?.id||rnd(),ver:rnd(),hash:h};
   await storeAuth().setJSON('users',[...users.filter(u=>u.id!==row.id),row]);
   return resp({ok:true,id:row.id});
  }
  if(p.length===2&&p[1]==='users'&&method==='GET'){return resp({users:(await allUsers()).map(({id,name})=>({id,name}))})}
  if(p.length===4&&p[1]==='stage'&&method==='PUT'&&relOK(p[2])&&fileOK(p[3])){
   const len=Number(req.headers.get('content-length')||0);if(len>2300000)return resp({ok:false},413);
   const b=await req.arrayBuffer();if(b.byteLength<1||b.byteLength>2300000)return resp({ok:false},413);
   const expected=req.headers.get('x-content-sha256'),actual=sha(Buffer.from(b));if(!eq(expected,actual))return resp({ok:false},400);
   const s=storeData(),key=p[2]+'/'+p[3];await s.set(key,b);
   const got=await get(s,key,'arrayBuffer');if(!got||sha(Buffer.from(got))!==actual)return resp({ok:false},503);
   return resp({ok:true,sha:actual,size:b.byteLength});
  }
  if(p.length===2&&p[1]==='activate'&&method==='POST'){
   const {release,manifest}=await json(req);if(!relOK(release)||!manifest||typeof manifest!=='object')return resp({ok:false},400);
   const names=Object.keys(manifest);if(names.length<4||names.length>100||!names.includes('index.html')||!names.includes('guide.html')||names.some(n=>!fileOK(n)||!Number.isSafeInteger(manifest[n]?.size)||manifest[n].size<1||manifest[n].size>2300000||!(/^[a-f0-9]{64}$/.test(manifest[n]?.sha))))return resp({ok:false},400);
   const s=storeData();const list=await s.list({prefix:release+'/',consistency:'strong'});const actual=new Set(list.blobs.map(x=>x.key));if(names.some(n=>!actual.has(release+'/'+n)))return resp({ok:false,reason:'missing files'},409);
   const index=await get(s,release+'/index.html','arrayBuffer');if(!index||sha(Buffer.from(index))!==manifest['index.html'].sha)return resp({ok:false},409);
   await s.setJSON(release+'/manifest',manifest);await s.setJSON('current',{release});return resp({ok:true,release,files:names.length});
  }
  if(p.length===2&&p[1]==='status'&&method==='GET')return resp({ok:true,current:await get(storeData(),'current')});
  return resp({ok:false},404)
 }
 if(p.length===1&&p[0]==='login'&&method==='POST'){
  if(!originOK(req))return resp({ok:false},403);
  const {code}=await json(req);if(typeof code!=='string'||code.length<4||code.length>40)return blank();
  if(!await rate(ctx,c))return resp({ok:false},429);
  const users=await allUsers(),hash=mac(c.secret,'code:'+code.trim());const user=users.find(u=>eq(u.hash,hash));
  if(!user)return blank();
  return resp({ok:true},200,JSONTYPE,{'Set-Cookie':cookie(sign(c,user),604800)});
 }
 const users=await allUsers(),sess=session(c,req,users);
 if(!sess)return p[0]==='view'&&method==='GET'?resp('',303,'text/plain',{Location:'/'}):blank();
 if(p.length===1&&p[0]==='logout'&&method==='POST'&&originOK(req)&&eq(req.headers.get('x-md-session'),sess.sid))return resp({ok:true},200,JSONTYPE,{'Set-Cookie':cookie('',0)});
 if(p.length===1&&p[0]==='prefs'&&method==='POST'){
  if(!originOK(req)||!eq(req.headers.get('x-md-session'),sess.sid))return blank();
  const {key,value}=await json(req);if(!KEYS.includes(key)||typeof value!=='string'||value.length>850000)return resp({ok:false},400);
  await storePrefs().setJSON(sess.uid+'/'+key,value);return resp({ok:true});
 }
 if(method!=='GET'&&method!=='HEAD')return resp({ok:false},405);
 const s=storeData();
 if(p.length===1&&p[0]==='view'){
  const [page,values]=await Promise.all([loadViewData(s),loadSettings(sess)]);
  if(!page?.html)return resp('数据暂未就绪',503,'text/plain; charset=utf-8');
  const {html,rel,manifest}=page;
  return resp(method==='HEAD'?null:indexTransform(html,rel,sess,values,manifest,c),200,contentName('index.html'));
 }
 if(p.length===1&&p[0]==='guide'){
  const cur=await get(s,'current');if(!relOK(cur?.release))return resp('数据暂未就绪',503,'text/plain; charset=utf-8');
  const html=await get(s,cur.release+'/guide.html','text');if(!html)return resp('数据暂未就绪',503,'text/plain; charset=utf-8');
  return resp(method==='HEAD'?null:html,200,contentName('guide.html'));
 }
 if(p.length===3&&p[0]==='assets'&&relOK(p[1])&&fileOK(p[2])&&p[2].endsWith('.bin')){
  const manifest=await loadManifest(s,p[1]);if(!manifest||!Object.hasOwn(manifest,p[2]))return resp({ok:false},404);
  const value=await get(s,p[1]+'/'+p[2],'arrayBuffer');if(!value)return resp({ok:false},404);
  return resp(method==='HEAD'?null:value,200,contentName(p[2]),{'Content-Length':String(value.byteLength)});
 }
 return resp({ok:false},404)
}
export async function onRequest(ctx){try{const c=config(ctx);if(!c)return resp({ok:false},503);return await handle(ctx,c)}catch{return resp({ok:false},503)}}
export default onRequest;
