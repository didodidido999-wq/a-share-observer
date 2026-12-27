import {getStore} from '@edgeone/pages-blob';
import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
const JSONTYPE='application/json; charset=utf-8';
const BASE='/api/md/';
const KEYS=['anniu.actions.20261224.v2','anniu.actions.20261224.v2.layout','anniu.actions.20261224.v2.directions.v5','MarketDesk.displayTheme'];
const MACRO='macro-00.bin';
const BOOKS=['MarketDesk.macro.v1.symbols','MarketDesk.macro.v1.notes'];
const sha=x=>createHash('sha256').update(x).digest('hex');
const mac=(s,x)=>createHmac('sha256',s).update(x).digest('hex');
const eq=(a,b)=>typeof a==='string'&&typeof b==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const rnd=()=>randomBytes(24).toString('hex');
const safe=x=>JSON.stringify(x).replace(/</g,'\\u003c').replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
const headers={'Cache-Control':'private, no-store, max-age=0, must-revalidate','Pragma':'no-cache','Vary':'Cookie, Authorization','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow, noarchive','X-Frame-Options':'DENY'};
function resp(body,status=200,type=JSONTYPE,extra={}){return new Response(type===JSONTYPE?JSON.stringify(body):body,{status,headers:{...headers,'Content-Type':type,...extra}})}
const json=async r=>{const n=Number(r.headers.get('content-length')||0);if(n>1048576)throw Error('too large');const t=await r.text();if(t.length>1048576)throw Error('too large');return JSON.parse(t)};
const get=(s,k,type='json')=>s.get(k,{type,consistency:'strong'});
const fileOK=n=>/^(index\.html|guide\.html|(?:quotes|cycle|brief|hot|snap|groups|recent|scan|actions)-\d{2}\.bin|k-\d{3}\.bin|macro-00\.bin)$/.test(n);
const relOK=r=>/^r[0-9]{8}-[a-f0-9]{12}$/.test(r);
function mayRead(manifest,uid){
 const cfg=manifest?.[MACRO]?.access;
 return !!(cfg?.meta?.schema===1&&(cfg.readers==='all'||Array.isArray(cfg.readers)&&cfg.readers.includes(uid)));
}
function startupFile(file){return /^(?:brief|hot)-/.test(file)}
// Issued only after strong read-back. Never store publisher receipts in a user-visible manifest.
const receipt=(c,release,name,digest,size)=>mac(c.secret,JSON.stringify(['md-stage/v1',release,name,digest,size]));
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
  const boot = entries.filter(([file])=>/^(?:brief|hot)-/.test(file));
  const report = {local:0, network:0, bytes:0, checked:0, total:boot.length||entries.length};
  let shellInfo="", stopped = false, lastData = 0, bucket, key, restoreLogin = null;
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
      if(file!=="ui")report.local++;
    }else{
      const response=await nativeFetch(input,options);
      if(!response.ok||response.status!==200)return response;
      body=await response.arrayBuffer();
      stoppedBy(signal);
      if(!await matches(body,meta))throw new Error('行情分块校验失败，请刷新重试');
      if(file!=="ui"){report.network++;report.bytes+=body.byteLength}
      put(slot,body,aad).catch(()=>{});
    }
    if(stopped)throw new DOMException('Signed out','AbortError');
    if(file==='ui')shellInfo=(bytes?'复用程序':'下载程序')+' · '+(performance.now()/1000).toFixed(2)+' 秒就绪';
    else if(!boot.length||/^(?:brief|hot)-/.test(file))show(++report.checked);
    return new Response(body,{headers:{'Content-Type':'application/octet-stream','Content-Length':String(body.byteLength),'Cache-Control':'private, no-store'}});
  }
  const preload=new Map();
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
    if(preload.has(file)){
      const p=preload.get(file);preload.delete(file);
      return p.then(result=>{stoppedBy(options?.signal||req?.signal);if(stopped)throw Error('Signed out');if(result.error)throw result.error;return result.value});
    }
    return chunk(input,options,file,cfg.files[file],options?.signal||req?.signal);
  };

  // Only the immutable template enters encrypted storage. Session fields,
  // current authorization, bookmarks and theme are supplied afresh by /view.
  if(cfg.template){
    (async()=>{
      const control=new AbortController(),timeout=setTimeout(()=>control.abort(),35000);
      const readPart=(url,k,meta)=>chunk(url,{credentials:'same-origin',cache:'no-store',signal:control.signal},k,meta,control.signal);
      try{
        if(!window.crypto?.subtle)throw Error('verification unavailable');
        const template=readPart('/api/md/program/'+cfg.release,'ui',cfg.template);
        for(const [k,meta] of boot){
          const part=readPart(path+k,k,meta).then(value=>({value}),error=>({error}));
          preload.set(k,part);
        }
        const response=await template;
        if(!response.ok||stopped)throw Error('application unavailable');
        const text=await response.text();
        if(!text.includes('<!--MD_SESSION-->')||stopped)throw Error('unexpected application');
        const doc=new DOMParser().parseFromString(text,'text/html');
        const scripts=[...doc.querySelectorAll('script')];
        if(scripts.length!==1||scripts[0].src||!scripts[0].textContent.includes('window.mdStart='))throw Error('unexpected format');
        const source=scripts[0].textContent;
        scripts[0].remove();
        const head=Array.from(doc.head.childNodes,n=>document.importNode(n,true));
        const body=Array.from(doc.body.childNodes,n=>document.importNode(n,true));
        document.head.replaceChildren(...head);
        document.body.replaceChildren(...body);
        document.documentElement.dataset.theme='light';
        const logout=document.createElement('button');
        logout.type='button';logout.className='border';logout.title=logout.textContent='退出';
        logout.onclick=()=>window.MD_LOGOUT();
        document.querySelector('header .headtools')?.appendChild(logout);
        const script=document.createElement('script');
        script.textContent=source;
        document.body.appendChild(script);
        if(!window.mdStart)throw Error('application unavailable');
        await window.mdStart;
      }catch{
        control.abort();
        if(!stopped){
          const button=document.createElement('a');button.href='/api/md/view?full=1'+location.hash;
          button.textContent='工作台未载入，点此用完整页面打开';
          button.style.cssText='display:block;padding:2em;background:#fff;color:#124273;font:16px system-ui';
          document.body.replaceChildren(button);
        }
      }finally{clearTimeout(timeout);preload.clear()}
    })();
  }
  function display() {
    const el=document.querySelector('.headtools .demo');
    if(!el||!document.querySelector('#rGrid tbody tr')||document.getElementById('rSplash'))return false;
    const nav=performance.getEntriesByType('navigation')[0], end=performance.now();
    const sec=ms=>(ms/1000).toFixed(2)+' 秒';
    const details=['打开到行情可见 '+sec(end),boot.length?'按需加载 · 仅大盘首屏':'整包加载'];
    if(restoreLogin!==null)details.push('提交到页面跳转 '+sec(restoreLogin));
    if(nav)details.push('页面首字节 '+sec(nav.responseStart));
    if(shellInfo)details.push(shellInfo);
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
 const canRead=mayRead(manifest,sess.uid);
 if(!canRead)for(const k of BOOKS)delete values[k];
 for(const [file,item] of Object.entries(manifest||{})){
  if(file===MACRO&&!canRead)continue;
  if(fileOK(file)&&file.endsWith('.bin')&&Number.isSafeInteger(item?.size)&&item.size>0&&item.size<=2300000&&/^[a-f0-9]{64}$/.test(item.sha))files[file]={sha:item.sha,size:item.size};
 }
 // This domain-separated cache secret never authenticates any request. Do not persist it.
 const scope=mac(c.secret,'desk-cache/id/v1/'+sess.uid+'/'+sess.ver).slice(0,24);
 const key=mac(c.secret,'desk-cache/key/v1/'+sess.uid+'/'+sess.ver+'/'+rel);
 const template=html===fastView?{sha:manifest['index.html'].sha,size:manifest['index.html'].size}:null;
 const cfg=safe({release:rel,scope,key,files,template});
 const bootstrap='<script>'+privateBootstrap+'('+cfg+');document.currentScript?.remove();</script>';
 const meta=canRead?'<script>window.MD_MACRO_META='+safe(manifest[MACRO].access.meta)+';</script>':'';
 const scripts=storageScript(rel,sess,values)+meta+bootstrap;
 return html.replace('<!--MD_SESSION-->',()=>scripts)
   .replace('</button></div>\n</div></header>','</button><button class="border" type="button" onclick="window.MD_LOGOUT()" title="退出">退出</button></div>\n</div></header>');
}
const fastView='<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>MarketDesk · 大盘、日 K 与宏观 · R6</title><style>body{margin:0;background:#f6f8fb;font:15px system-ui;color:#33495f}#rSplash{text-align:center;padding:36vh 1em 1em}a{color:#285981}p{text-align:center}</style></head><body><div id="rSplash" role="status">核验收盘数据</div><p><a href="/api/md/view?full=1">完整页面</a></p><!--MD_SESSION--></body></html>';
function fastCompatible(manifest){
 const entry=manifest?.['index.html'];
 return entry?.size>100000&&entry.size<=2300000&&/^[0-9a-f]{64}$/.test(entry.sha)&&
   !!manifest['brief-00.bin']&&!!manifest['hot-00.bin']&&!!manifest['scan-00.bin'];
}
async function loadViewData(s,full=false) {
 const current=await get(s,'current');
 const rel=current?.release;
 if(!relOK(rel))return null;
 const manifest=await loadManifest(s,rel);
 const fast=!full&&fastCompatible(manifest);
 const html=fast?fastView:await get(s,rel+'/index.html','text');
 return {rel,html,manifest};
}
async function loadSettings(sess,keys=KEYS) {
 const ps=storePrefs(),values={};
 await Promise.all(keys.map(async k=>{const v=await get(ps,sess.uid+'/'+k);if(typeof v==='string')values[k]=v}));
 return values;
}
function contentName(n){return n.endsWith('.html')?'text/html; charset=UTF-8':'application/octet-stream'}
const publishUI=String.raw`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>安牛 · 私有版本发布</title>
<style>body{margin:0;background:#f4f7fb;color:#172e45;font:15px/1.65 system-ui,sans-serif}main{margin:9vh auto;max-width:660px;padding:20px}h1{font-size:24px;margin:8px 0 24px}header,footer{display:flex;align-items:center;justify-content:space-between}header{border-bottom:1px solid #ccd7e1}footer{margin-top:20px}form,section{padding:24px 0}label,small,p{display:block;color:#526980}input,button{font:inherit;border-radius:5px;padding:8px 14px;border:1px solid #bfcede;margin:7px 6px 6px 0;box-sizing:border-box;max-width:100%}button{color:#13436e;background:white;cursor:pointer}input[type=password]{width:min(360px,100%)}button:disabled{opacity:.55;cursor:default}button.primary{color:white;background:#185c97;border-color:#185c97}strong{font-variant-numeric:tabular-nums}progress{width:100%;accent-color:#185c97}#state{overflow-wrap:anywhere}a{color:#185c97;text-decoration:none}[hidden]{display:none!important}</style></head>
<body><main><header><h1>私有版本发布</h1><a href="/api/md/view">返回工作台</a></header>
<form id="auth" method="post" action="/api/md/publish"><label for="token">发布密钥</label>
<input id="token" type="password" autocomplete="current-password" maxlength="512" required><button class="primary" type="submit">验证权限</button>
<small>仅接受发布凭据。日常看盘密钥无法发布。</small></form>
<section hidden id="desk"><strong id="current"></strong><p><label for="files">选择安牛发布包</label><input type="file" accept=".mdpack" id="files"></p><p id="summary"></p>
<progress hidden id="meter"></progress><footer><button id="stage" class="primary" disabled>上传并校验</button><button id="switch" class="primary" hidden>启用新版本</button><button id="rollback" hidden>恢复上一版</button><button id="end">结束发布</button></footer></section>
<p role="status" id="state" aria-live="polite"></p></main><script nonce="__NONCE__">
'use strict';
(()=>{
 const $=s=>document.getElementById(s),status=text=>{$('state').textContent=text};
 let key='',deadline=0,prev='',pkg,receipts,prior='',busy=false,timer;
 const releaseName=/^r[0-9]{8}-[a-f0-9]{12}$/;
 const hex=async b=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),n=>n.toString(16).padStart(2,'0')).join('');
 const expect=ok=>{if(!ok)throw Error('版本或文件校验未通过。')};
 function forget(){
  key='';deadline=0;pkg=null;receipts=null;clearTimeout(timer);
  $('token').value='';$('files').value='';$('summary').textContent='';$('desk').hidden=true;$('auth').hidden=false;
  $('stage').disabled=true;$('switch').hidden=$('rollback').hidden=$('meter').hidden=true;status('发布会话已结束。')
 }
 function lock(v){busy=v;for(const id of ['files','switch','rollback','end'])$(id).disabled=v}
 async function api(verb,path,obj,digest){
  if(!key||Date.now()>deadline){forget();throw Error('授权超时，请重新验证。')}
  const headers={'Authorization':'Bearer '+key};
  if(obj)headers['Content-Type']=digest?'application/octet-stream':'application/json';
  if(digest)headers['X-Content-SHA256']=digest;
  const res=await fetch('/api/md/admin/'+path,{method:verb,cache:'no-store',credentials:'omit',redirect:'error',headers,signal:AbortSignal.timeout(45000),body:digest?obj:obj?JSON.stringify(obj):undefined});
  if(res.status===401){forget();throw Error('发布凭据无效。')}
  if(res.status===409)throw Error('线上版本或文件已变更，请重新核对。');
  if(!res.ok)throw Error('请求失败，状态码 '+res.status);
  const result=await res.json();expect(result.ok);return result
 }
 async function current(){
  const data=await api('GET','status');
  expect(data.onDemand===1&&releaseName.test(data.current?.release));return data.current.release
 }
 function tell(e){status(e instanceof TypeError?'网络异常，请重新核对当前版本。':e.message)}
 $('auth').onsubmit=async e=>{
  e.preventDefault();if(busy)return;busy=true;
  key=$('token').value;$('token').value='';deadline=Date.now()+900000;
  try{
   prev=await current();$('current').textContent='当前版本　'+prev;
   $('auth').hidden=true;$('desk').hidden=false;timer=setTimeout(forget,900000);
   status('验证通过。授权仅本页有效，15 分钟后自动失效。')
  }catch(e){forget();tell(e)}finally{lock(false)}
 };
 $('end').onclick=forget;addEventListener('pagehide',forget);
 $('files').onchange=async()=>{
  const file=$('files').files[0];pkg=null;receipts=null;$('stage').disabled=true;$('switch').hidden=true;
  $('summary').textContent='';$('meter').hidden=true;if(!file)return;
  try{
   lock(true);status('正在本地校验文件…');
   expect(file.size>4&&file.size<220000000);
   let n=new DataView(await file.slice(0,4).arrayBuffer()).getUint32(0);
   expect(n>0&&n<1000000);
   const desc=JSON.parse(await file.slice(4,4+n).text()),{manifest,release,meta}=desc;
   expect(releaseName.test(release)&&release.slice(1,9)>=prev.slice(1,9)&&meta?.schema===1&&/^[a-f0-9]{64}$/.test(meta.sha256)&&/^\d{4}-\d\d-\d\d$/.test(meta.asof));
   const names=Object.keys(manifest);
   expect(names.length<=160&&['index.html','guide.html','brief-00.bin','snap-00.bin','hot-00.bin','groups-00.bin','recent-00.bin','scan-00.bin','k-000.bin','macro-00.bin'].every(v=>names.includes(v)));
   expect(release.endsWith('-'+(await hex(new TextEncoder().encode(JSON.stringify(manifest)))).slice(0,12)));
   const parts=new Map();let i=4+n;
   for(const name of names){
    const {size,sha}=manifest[name];
    expect(/^(?:index\.html|guide\.html|(?:brief|hot|snap|groups|recent|scan)-\d{2}\.bin|k-\d{3}\.bin|macro-00\.bin)$/.test(name)&&Number.isSafeInteger(size)&&size>0&&size<=2300000);
    const data=file.slice(i,i+size);expect(data.size===size&&await hex(await data.arrayBuffer())===sha);i+=size;parts.set(name,data);
   }
   expect(file.size===i);
   expect((await parts.get('index.html').text()).includes(meta.r5));
   const decoded=await new Response(parts.get('macro-00.bin').stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
   expect(await hex(decoded)===meta.sha256);
   pkg={manifest,release,meta,names,parts};
   $('summary').textContent='待发布　'+release+'　·　'+names.length+' 个文件　·　'+(file.size/1e6).toFixed(2)+' MB　·　宏观截至 '+meta.asof+'，对所有已登录用户可见。';
   if(prev===release){status('当前已是此版本。');return}
   $('stage').disabled=false;status('本地校验完成。上传后需单独启用。')
  }catch{status('文件不完整、版本不匹配或行情日期早于线上版本。')}finally{lock(false)}
 };
 $('stage').onclick=async()=>{
  if(!pkg||busy)return;
  const {release,names,parts,manifest}=pkg;
  lock(true);$('stage').disabled=true;receipts={};
  const meter=$('meter');meter.hidden=false;meter.max=names.length;meter.value=0;
  let i=0,failed=false;
  try{
   expect(prev===await current());
   async function worker(){
    while(!failed&&i<names.length){
     const name=names[i++];
     try{
      const proof=manifest[name],res=await api('PUT','stage/'+release+'/'+name,parts.get(name),proof.sha);
      expect(res.size===proof.size&&res.sha===proof.sha&&/^[0-9a-f]{64}$/.test(res.receipt));
      receipts[name]=res.receipt;meter.value++;status('已校验 '+meter.value+' / '+names.length)
     }catch(e){failed=true;throw e}
    }
   }
   const answers=await Promise.allSettled([worker(),worker(),worker()]);
   for(const a of answers)if(a.status==='rejected')throw a.reason;
   expect(Object.keys(receipts).length===names.length);
   $('switch').hidden=false;status('上传校验通过。线上仍运行 '+prev+'。')
  }catch(e){receipts=null;$('stage').disabled=false;tell(e)}finally{lock(false)}
 };
 async function change(rollback){
  if(busy||(!rollback&&(!pkg||!receipts)))return;
  lock(true);
  try{
   const target=rollback?prior:pkg.release;
   expect(releaseName.test(target)&&prev===await current());
   const request={release:target,previous:prev};
   if(!rollback)Object.assign(request,{manifest:pkg.manifest,receipts,macro:{readers:'all',meta:pkg.meta}});
   status('切换中…');
   const result=await api('POST',rollback?'restore':'activate',request);
   expect(result.release===target&&target===await current());
   prior=prev;prev=target;$('current').textContent='当前版本　'+prev;
   $('rollback').hidden=rollback;$('rollback').textContent='恢复 '+prior;
   $('stage').disabled=true;$('switch').hidden=true;$('files').value='';$('summary').textContent='';$('meter').hidden=true;
   pkg=null;receipts=null;status('已核对线上版本　'+target)
  }catch(e){tell(e)}finally{lock(false)}
 }
 $('switch').onclick=()=>change(false);$('rollback').onclick=()=>change(true);
})();
</script></body></html>
`;
function releaseConsole(){
 const nonce=rnd();
 return resp(publishUI.replace('__NONCE__',nonce),200,contentName('index.html'),{
  'Content-Security-Policy':"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
  'Cross-Origin-Opener-Policy':'same-origin'
 });
}
// Local writer queue. Cross-worker publishing still requires one external publisher.
let writes=Promise.resolve();
function serialized(job){
 const current=writes.then(job,job);
 writes=current.then(()=>{},()=>{});
 return current;
}
async function handle(ctx,c,locked=false){
 const req=ctx.request,url=new URL(req.url),p=url.pathname.slice(BASE.length).split('/'),method=req.method;
 if(!url.pathname.startsWith(BASE)||p.some(k=>!k||k.includes('%')))return resp({ok:false},404);
 const admin=eq(req.headers.get('authorization')||'', 'Bearer '+c.admin);
 if(p.length===1&&p[0]==='publish'&&method==='GET'){
  if(!session(c,req,await allUsers()))return resp('',303,'text/plain',{Location:'/'});
  return releaseConsole();
 }
 if(p[0]==='admin'){
  if(!originOK(req))return blank();
  const deployKey=ctx.env?.MD_PUBLISH_TOKEN??process.env.MD_PUBLISH_TOKEN;
  const publisher=typeof deployKey==='string'&&/^[a-f0-9]{64,128}$/.test(deployKey)&&
   eq(req.headers.get('authorization')||'','Bearer '+deployKey)&&['status','stage','activate','restore'].includes(p[1]);
  if(!admin&&!publisher)return blank();
  if(!locked&&(method==='PUT'||method==='POST'))return serialized(()=>handle(ctx,c,true));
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
   const s=storeData(),key=p[2]+'/'+p[3];
   if(await loadManifest(s,p[2]))return resp({ok:false,reason:'sealed'},409);
   // A retry may acknowledge identical bytes, never replace an already receipted object.
   const prior=await get(s,key,'arrayBuffer');
   if(!prior)await s.set(key,b);
   const got=prior||await get(s,key,'arrayBuffer');
   if(!got||got.byteLength!==b.byteLength||sha(Buffer.from(got))!==actual)return resp({ok:false},prior?409:503);
   return resp({ok:true,sha:actual,size:b.byteLength,receipt:receipt(c,p[2],p[3],actual,b.byteLength)});
  }
  if(p.length===2&&p[1]==='activate'&&method==='POST'){
   const {release,manifest,macro,previous,receipts}=await json(req);if(!relOK(release)||!manifest||typeof manifest!=='object')return resp({ok:false},400);
   const names=Object.keys(manifest);if(names.length<4||names.length>160||!names.includes('index.html')||!names.includes('guide.html')||names.some(n=>!fileOK(n)||!Number.isSafeInteger(manifest[n]?.size)||manifest[n].size<1||manifest[n].size>2300000||!(/^[a-f0-9]{64}$/.test(manifest[n]?.sha))))return resp({ok:false},400);
   const s=storeData();
   const lazy=names.some(startupFile);
   if(lazy&&(!['brief-00.bin','hot-00.bin','snap-00.bin','recent-00.bin','groups-00.bin','k-000.bin','scan-00.bin'].every(n=>names.includes(n))||!relOK(previous)))return resp({ok:false},400);
   if(!admin&&(!lazy||macro?.readers!=='all'||!names.includes(MACRO)||release.slice(1,9)<previous.slice(1,9)))return resp({ok:false},400);
   const record=Object.fromEntries(names.map(n=>[n,{sha:manifest[n].sha,size:manifest[n].size}]));
   if(names.includes(MACRO)){
    const {readers,meta}=macro||{};
    if(!lazy||meta?.schema!==1||!(/^[a-f0-9]{64}$/.test(meta.sha256))||!(/^[a-f0-9]{64}$/.test(meta.r5))||
       !Array.isArray(meta.marks?.notes)||!Array.isArray(meta.marks?.symbols)||safe(meta).length>80000)return resp({ok:false},400);
    if(readers!=='all'){
     const users=await allUsers();
     if(!Array.isArray(readers)||!readers.length||readers.some(id=>!users.some(u=>u.id===id)))return resp({ok:false},400);
    }
    record[MACRO].access={readers,meta};
   }
   if(await loadManifest(s,release))return resp({ok:false,reason:'sealed'},409);
   if(receipts!==undefined){
    if(!receipts||typeof receipts!=='object'||Array.isArray(receipts)||Object.keys(receipts).length!==names.length||
       names.some(n=>!eq(receipts[n],receipt(c,release,n,record[n].sha,record[n].size))))return resp({ok:false,reason:'invalid receipts'},409);
   }else{
    // Legacy publisher. Verify every byte without assuming list() returns every page.
    for(const n of names){
     if(n==='index.html')continue;
     const chunk=await get(s,release+'/'+n,'arrayBuffer');
     if(!chunk||chunk.byteLength!==record[n].size||sha(Buffer.from(chunk))!==record[n].sha)return resp({ok:false,reason:'missing files'},409);
    }
   }
   const index=await get(s,release+'/index.html','arrayBuffer');if(!index||index.byteLength!==record['index.html'].size||sha(Buffer.from(index))!==record['index.html'].sha)return resp({ok:false},409);
   if(previous!==undefined&&(await get(s,'current'))?.release!==previous)return resp({ok:false,reason:'changed'},409);
   await s.setJSON(release+'/manifest',record);await s.setJSON('current',{release});return resp({ok:true,release,files:names.length});
  }
  if(p.length===2&&p[1]==='restore'&&method==='POST'){
   const {release,previous}=await json(req);
   if(!relOK(release)||!relOK(previous))return resp({ok:false},400);
   const s=storeData(),r=await loadManifest(s,release);
   if(!r?.['index.html'])return resp({ok:false},404);
   const buf=await get(s,release+'/index.html','arrayBuffer');
   if(!buf||sha(Buffer.from(buf))!==r['index.html'].sha||(await get(s,'current'))?.release!==previous)return resp({ok:false},409);
   await s.setJSON('current',{release});return resp({ok:true,release});
  }
  if(p.length===2&&p[1]==='status'&&method==='GET')return resp({ok:true,onDemand:1,current:await get(storeData(),'current')});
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
  const {key,value}=await json(req);if(BOOKS.includes(key)){
   const s=storeData(),current=await get(s,'current');
   if(!relOK(current?.release)||!mayRead(await loadManifest(s,current.release),sess.uid))return blank();
  }else if(!KEYS.includes(key))return resp({ok:false},400);
  if(typeof value!=='string'||value.length>850000)return resp({ok:false},400);
  await storePrefs().setJSON(sess.uid+'/'+key,value);return resp({ok:true});
 }
 if(method!=='GET'&&method!=='HEAD')return resp({ok:false},405);
 const s=storeData();
 if(p.length===1&&p[0]==='view'){
  const [page,values]=await Promise.all([loadViewData(s,url.searchParams.get("full")==="1"),loadSettings(sess,[...KEYS,...BOOKS])]);
  if(!page?.html)return resp('数据暂未就绪',503,'text/plain; charset=utf-8');
  const {html,rel,manifest}=page;
  return resp(method==='HEAD'?null:indexTransform(html,rel,sess,values,manifest,c),200,contentName('index.html'));
 }
 if(p.length===2&&p[0]==='program'&&relOK(p[1])){
  const manifest=await loadManifest(s,p[1]);
  if(!fastCompatible(manifest))return resp({ok:false},404);
  const data=await get(s,p[1]+'/index.html','arrayBuffer'),meta=manifest['index.html'];
  if(!data||data.byteLength!==meta.size||sha(Buffer.from(data))!==meta.sha)return resp({ok:false},503);
  return resp(method==='HEAD'?null:data,200,'application/octet-stream',{'Content-Length':String(data.byteLength)});
 }
 if(p.length===1&&p[0]==='guide'){
  const cur=await get(s,'current');if(!relOK(cur?.release))return resp('数据暂未就绪',503,'text/plain; charset=utf-8');
  const html=await get(s,cur.release+'/guide.html','text');if(!html)return resp('数据暂未就绪',503,'text/plain; charset=utf-8');
  return resp(method==='HEAD'?null:html,200,contentName('guide.html'));
 }
 if(p.length===3&&p[0]==='assets'&&relOK(p[1])&&fileOK(p[2])&&p[2].endsWith('.bin')){
  const manifest=await loadManifest(s,p[1]);if(!manifest||!Object.hasOwn(manifest,p[2]))return resp({ok:false},404);
  if(p[2]===MACRO&&(!mayRead(manifest,sess.uid)||(await get(s,'current'))?.release!==p[1]))return resp({ok:false},404);
  const value=await get(s,p[1]+'/'+p[2],'arrayBuffer');if(!value)return resp({ok:false},404);
  return resp(method==='HEAD'?null:value,200,contentName(p[2]),{'Content-Length':String(value.byteLength)});
 }
 return resp({ok:false},404)
}
export async function onRequest(ctx){try{const c=config(ctx);if(!c)return resp({ok:false},503);return await handle(ctx,c)}catch{return resp({ok:false},503)}}
export default onRequest;
