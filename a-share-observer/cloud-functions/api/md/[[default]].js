import {getStore} from '@edgeone/pages-blob';
import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {gunzipSync,gzipSync} from 'node:zlib';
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
// An inherited asset resolves directly to its immutable physical version, not a chain.
const assetKey=(rel,name,item)=>{const ref=item?.ref??rel;if(typeof ref!=='string'||!relOK(ref)||!fileOK(name))throw Error('bad asset reference');return ref+'/'+name};
const retentionKey=rel=>'daily-v1/'+rel;
const dailyGrace=24*3600000;
const expiredDaily=row=>row?.schema===1&&Number.isSafeInteger(row.created)&&row.created<=Date.now()-dailyGrace;
const readAsset=(s,rel,name,item,type)=>get(s,assetKey(rel,name,item),type);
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
// Explicit pagination is fail-closed; no assumption that list() returns one full snapshot.
async function storageKeys(s,prefix){
 const keys=new Set(),seen=new Set();let cursor;
 for(let i=0;i<2000;i++){
  const page=await s.list({prefix,paginate:false,consistency:'strong',...(cursor?{cursor}:{})});
  if(!Array.isArray(page?.blobs))throw Error('incomplete listing');
  for(const item of page.blobs){
   if(typeof item?.key!=='string'||!item.key.startsWith(prefix)||keys.has(item.key))throw Error('unstable listing');
   keys.add(item.key);if(keys.size>100000)throw Error('listing bound');
  }
  if(!page.cursor)return keys;
  if(typeof page.cursor!=='string'||seen.has(page.cursor))throw Error('bad cursor');
  seen.add(page.cursor);cursor=page.cursor;
 }
 throw Error('listing bound');
}
async function dailyPlan(s){
 const current=(await get(s,'current'))?.release;if(!relOK(current))return null;
 const all=await storageKeys(s,'r'),markers=await storageKeys(s,'daily-v1/');
 if(!all.has(current+'/manifest'))return null;
 const expired=new Map();
 for(const key of markers){
  const rel=key.slice('daily-v1/'.length);if(!relOK(rel)||rel===current)continue;
  const row=await get(s,key);
  if(!expiredDaily(row)||!Array.isArray(row.owned)||row.owned.length>160||
     row.owned.some(x=>!Array.isArray(x)||x.length!==2||!fileOK(x[0])||!Number.isSafeInteger(x[1])||x[1]<1||x[1]>2300000)||
     new Set(row.owned.map(x=>x[0])).size!==row.owned.length)continue;
  expired.set(rel,row);
 }
 // Retain every unmarked major/legacy manifest and all recent daily/current manifests.
 // Every referenced object is pinned even if its physical version has expired.
 const referenced=new Set();
 for(const key of all){
  const m=key.match(/^(r[0-9]{8}-[a-f0-9]{12})\/manifest$/);if(!m||expired.has(m[1]))continue;
  const manifest=await loadManifest(s,m[1]);if(!manifest||typeof manifest!=='object'||Array.isArray(manifest))return null;
  for(const [name,entry] of Object.entries(manifest)){
   if(!fileOK(name)||!entry||!Number.isSafeInteger(entry.size)||!(/^[a-f0-9]{64}$/.test(entry.sha)))return null;
   const physical=assetKey(m[1],name,entry);if(!all.has(physical))return null;referenced.add(physical);
  }
 }
 // Remove expired manifests first; an old open tab can refresh after a 24h grace.
 // A bounded batch prevents function runtime exhaustion. Retention records survive until no owned objects remain.
 const candidates=[];let bytes=0;
 for(const rel of [...expired.keys()].sort())if(all.has(rel+'/manifest'))candidates.push([rel+'/manifest',0]);
 for(const rel of [...expired.keys()].sort()){
  const row=expired.get(rel);
  for(const [name,size] of row.owned){
   const key=rel+'/'+name;if(all.has(key)&&!referenced.has(key))candidates.push([key,size]);
  }
  if(!all.has(rel+'/manifest')&&row.owned.every(([name])=>!all.has(rel+'/'+name)))candidates.push([retentionKey(rel),0]);
 }
 const selected=candidates.slice(0,24);bytes=selected.reduce((n,x)=>n+x[1],0);
 if((await get(s,'current'))?.release!==current)return null;
 return {current,keys:selected.map(x=>x[0]),bytes,remaining:candidates.length-selected.length};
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

// Macro brief. Only public presentation rules. All figures come from the authorized, verified archive.
const briefPanel = String.raw`/*md-brief-v1*/
const {items,asof:latest,min}=db;
const deskItems=new Map(items.map(it=>[it.i,it]));
const preceding=d=>new Date(Date.parse(d+'T00:00:00Z')-86400000).toISOString().slice(0,10);
const rangeAt=(i,d)=>{const it=deskItems.get(i);return it?it.v.filter(b=>b[0]<=(it.late?preceding(d):d)):[]};
const asPct=n=>(n>0?'+':'')+n.toFixed(2)+'%';
const showD=d=>d.slice(5).replace('-','/');
const sign=n=>n>=0?'涨'+n.toFixed(2)+'%':'跌'+(-n).toFixed(2)+'%';
function common(ids,d,offset){
 const data=ids.map(i=>rangeAt(i,d));
 const aligned=data[0].map(v=>v[0]).filter(k=>data.every(a=>a.some(v=>v[0]===k)));
 const start=aligned.at(-1-offset),end=aligned.at(-1);
 if(!start||!end)return;
 const bars=data.map(a=>a.filter(v=>v[0]>=start&&v[0]<=end));
 return {start,end,bars,move:bars.map(a=>(a.at(-1)[4]/a[0][4]-1)*100)};
}
function snapshotGroup(day,names){
 try{
  const a=api.rows(day,names);
  if(!a||a.pending){a?.pending?.catch(()=>{});return}
  return a.date<=day&&a.rows?.length?a:null
 }catch{return null}
}
// Old notes only qualify when a concrete comparison can be calculated at the date of the note.
function studyOf(p){
 const t=p.tags+' '+p.title+' '+p.brief+' '+p.proof;
 const key=p.tags.match(/(?:^| )主线[=＝]([^ ]+)/)?.[1];
 if(key)return key;
 if(/恒指|恒科|恒生科技/.test(t)&&/强度/.test(p.brief)&&p.x.includes(1))return '港股强度';
 if(/费半|费城半导体/.test(t)&&p.x.includes(5))return '外围冲击';
 if(/恒科|恒生科技/.test(t)&&/传导|金龙|中概|领先/.test(t))return '跨市传导';
 if(/保险/.test(t)&&/券商|证券/.test(t)&&p.g.includes('保险'))return '金融分化';
 if(/股息率|高息股/.test(t)&&/估值|便宜|门槛/.test(t))return '红利估值';
 if(/稳市|宽基/.test(t)&&/不连续|资金动作|增量政策|稳指数/.test(t))return '稳市范围';
 if(/恒科/.test(t)&&/低点|创新低/.test(t)&&p.x.includes(1))return '谁先止跌';
 if(/恒科/.test(t)&&/弹性/.test(t))return '反弹弹性';
 return '';
}
function makeBrief(p){
 const theme=studyOf(p);
 const flag=p.tags.split(/\s+/);
 if(flag.includes('资料'))return {...p,archive:true};
 if(flag.includes('简报'))return p.brief&&p.note&&p.proof?{...p,theme,base:p.ref?.d}:{...p,archive:true};
 const doc=(title,brief,note,r,g=[],base)=>({...p,theme,title,brief,note,r:r.filter(i=>deskItems.has(i)&&!p.x.includes(i)),g,base,proof:p.brief+' '+p.proof+(p.src==='直播转写'?' 群友转写，未核原声。':'')});
 const d=p.d;
 if(theme==='外围冲击'){
  const a=rangeAt(3,d),b=rangeAt(5,d);
  const pairs=b.map(v=>[v,a.find(w=>w[0]>v[0])]).filter(([v,w])=>w&&Number.isFinite(v[5])&&Number.isFinite(w[5])).slice(-10);
  const down=pairs.slice().sort((x,y)=>x[0][5]-y[0][5])[0],up=pairs.slice().sort((x,y)=>y[0][5]-x[0][5])[0];
  if(down&&up&&down[0][5]<0&&up[0][5]>0){
   const event=([v,w])=>showD(v[0])+' 费半'+sign(v[5])+'，'+showD(w[0])+' 上证'+sign(w[5])+'。';
   const grp=snapshotGroup(up[1][0],['半导体']),h=grp?.rows[0];
   const sect=h?.n&&grp.date===up[1][0]&&h.ret!=null&&h.pos!=null?'当天沪深半导体组等权'+sign(h.ret)+'，'+h.n+' 只中 '+Math.round(h.pos*h.n/100)+' 只上涨。':'';
   const soft=[up,down].every(([v,w])=>Math.abs(w[5])<Math.abs(v[5]));
   return doc(soft?'上证对费半涨跌反应都小，行业强弱要另验':'外盘冲击下，上证没有双向减震',
     '他先谈国内指数抗跌，再看外盘。安牛取此前十组美股与下一沪深交易日中费半涨跌最大的两次。'+event(down)+event(up)+sect,
     '指数抗跌不能证明芯片股转强。若板块跑输市场、过半成分股仍下跌，就不把外盘反弹当行业启动依据。',[3],['半导体'],down[0][0]);
  }
 }
 if(theme==='港股强度'){
  const a=rangeAt(1,d),h=a.at(-1);
  let n=0;
  for(let j=a.length-1;j>0&&a[j][4]>a[j-1][4];--j)n++;
  if(n>=2){
   const start=a.at(-1-n);
   const pts=h[4]-start[4];
   const lead=rangeAt(0,d).filter(v=>v[0]>start[0]&&v[0]<=h[0]);
   const prior=Math.max(...lead.map(v=>v[4]));
   const csi=rangeAt(4,d).filter(v=>v[0]>=start[0]&&v[0]<=h[0]);
   if(lead.length===n&&csi[0]?.[0]===start[0]&&csi.at(-1)[0]===h[0]){
    const ret=(csi.at(-1)[4]/csi[0][4]-1)*100;
    return doc('恒指连涨 '+n+' 日，沪深300 同期'+sign(ret),
    '他承认走势改善，对强度仍有保留。安牛按 '+showD(start[0])+' 前收至 '+showD(h[0])+' 收盘，恒指增加 '+pts.toFixed(2)+' 点。恒科收于 '+lead.at(-1)[4]+'，'+(prior>lead.at(-1)[4]?'仍低于本轮最高收盘 '+prior+'。':'也收在这段时间的最高位。'),
    '检验港股能否带动 A 股，先看沪深300 相对起点 '+csi[0][4]+' 的变化。'+(ret<0?'若仍低于起点，暂时只能确认港股走强。':'同向也不能直接证明资金传导。'),[4],[],start[0]);
   }
  }
 }
 if(['跨市传导','港股强度','反弹弹性'].includes(theme)){
  const c=common([1,0,21,4],d,4);
  if(c){
   const [h,t,u,a]=c.move,leader=h>t?'恒指':'恒科';
   const b=c.bars[3][0][4].toFixed(2);
   const conclusion=h>0&&a<0?'沪深300 仍未跟上':h>0&&a>0?'沪深300 同向上行':'跨市接力尚待确认';
   const head=theme==='反弹弹性'?'恒科弹性看单日，区间更强的是'+leader:leader+'更强，'+conclusion;
   const gap=Math.abs(h-t).toFixed(2);
   const source=theme==='反弹弹性'?'他把反弹弹性和股息特征分开看。':/强度|走好/.test(p.brief)?'他认可走好迹象，对反弹力度仍有保留。':'先比较谁止跌，再验证涨势能否延伸到 A 股。';
   const nextPair=rangeAt(21,d).filter(v=>v[0]>=c.start&&v[0]<c.end&&v[5]>0).map(v=>[v,...[0,4].map(i=>rangeAt(i,d).find(b=>b[0]>v[0]))]).reverse().find(([,t1,a1])=>t1&&a1&&a1[0]===t1[0]&&t1[5]>0&&a1[5]<0);
   const contrast=nextPair&&theme==='跨市传导'?showD(nextPair[0][0])+' 美股金龙'+sign(nextPair[0][5])+'，'+showD(nextPair[1][0])+' 恒科'+sign(nextPair[1][5])+'，沪深300 却'+sign(nextPair[2][5])+'。':'';
   return doc(head,source+'安牛按 '+showD(c.start)+' 至 '+showD(c.end)+' 共同收盘日，恒指'+sign(h)+'，恒科'+sign(t)+'，相差 '+gap+' 个百分点。中国金龙'+sign(u)+'，沪深300 '+sign(a)+'。',
    contrast+(a<0?'先看沪深300 能否收回区间起点 '+b+'。若只靠港股回落缩小差距，A 股并没有接力。':'观察沪深300 能否守住起点 '+b+' 并继续走强。')+'美股收盘更晚，不能用同一天的涨跌推断先后。',[1,0,21,4],[],c.start);
  }
 }
 if(theme==='金融分化'&&/银行/.test(p.brief)&&/普跌/.test(p.brief)){
  const g=snapshotGroup(d,['保险','证券','银行']),rows=g?.rows||[];
  const [i,s,b]=['保险','证券','银行'].map(n=>rows.find(g=>g.name===n));
  if([i,s,b].every(r=>r?.n&&r.ret!=null&&r.pos!=null)){
   const say=r=>r.name+'等权'+sign(r.ret)+'（'+Math.round(r.pos*r.n/100)+'/'+r.n+' 家上涨）';
   return doc((i.ret>s.ret?'保险强于券商':'券商不弱于保险')+'，银行和大盘的因果要分开',
   '他将保险与券商分开看，并质疑银行上涨引发普跌的解释。安牛 '+showD(g.date)+' 沪深样本中，'+say(i)+'，'+say(s)+'，'+say(b)+'。',
   '若券商上涨占比降到一半以下，金融股的强势就没有普遍扩散。银行逆势上涨支持防守解释，单日收盘不能识别谁在买。',[61,20,23],['保险','证券','银行'],rangeAt(20,d).at(-2)?.[0]);
  }
 }
 if(theme==='红利估值'&&/股息/.test(p.proof)&&/网友/.test(p.proof)){
  const a=rangeAt(57,d).at(-1),b=rangeAt(59,d).at(-1);
  if(a?.[6]!=null&&b?.[6]!=null&&a[0]===b[0])return doc('高股息仍有空间，筛选先看派息能否持续',
   p.brief+'他只请大家讨论网友提出的多年平均股息率门槛。安牛 '+showD(a[0])+' 中证红利股息率 '+a[6].toFixed(2)+'%，央企红利 '+b[6].toFixed(2)+'%。这是当期指数值，不能套用网友提出的个股多年平均门槛。',
   '先看每股分红和现金流。如果股息率上升只因股价下跌、经营现金流又不足以覆盖派息，高股息就未必能提供保护。',[57,59]);
 }
 if(theme==='稳市范围'){
  const c=common([20,4,23,56],d,1);
  if(c){
   const [a,b,m,n]=c.move;
   return doc(a>m&&m<0?'上证50 比中证1000 更抗跌，稳市尚未扩散':'稳市效果要看中小盘是否同步',
   p.brief+'安牛 '+showD(c.end)+' 上证50 '+asPct(a)+'，沪深300 '+asPct(b)+'，中证1000 '+asPct(m)+'，中证2000 '+asPct(n)+'。',
   '看沪深300 与中证1000 能否一起收回上个交易日的 '+c.bars[1][0][4].toFixed(2)+' 和 '+c.bars[2][0][4].toFixed(2)+'。只收复大盘仍属局部修复，买家和净申购需另核。',[20,4,23,56],[],c.start);
  }
 }
 if(theme==='谁先止跌'&&p.ref?.d){
  const a=[0,1].map(i=>rangeAt(i,d).filter(v=>v[0]>=p.ref.d));
  const floor=a[1].reduce((l,v)=>!l||l[4]>v[4]?v:l,null);
  const it=a[0].find(v=>v[0]===floor?.[0]);
  if(it&&a.every(s=>s[0]?.[0]===p.ref.d)&&floor[4]<a[1][0][4]&&it[4]>a[0][0][4]){
   return doc('恒指收盘新低时，恒科还在前低之上',
    '他比较两个指数的低点。安牛从 '+showD(p.ref.d)+' 到 '+showD(floor[0])+'，恒指从 '+a[1][0][4]+' 降至 '+floor[4]+'，恒科却从 '+a[0][0][4]+' 升至 '+it[4]+'。',
    '先止跌不保证涨得快。若恒科收盘跌破 '+a[0][0][4]+'，原来的抗跌依据就失效。',[],[],p.ref.d)
  }
 }
 return {...p,archive:true};
}
const posts=db.posts.map(p=>{try{return makeBrief(p)}catch{return {...p,archive:true}}});
const firstnote=posts.at(-1)?.d||latest;
let fileModeBrief=false;
function briefControls(){
 const brief=activePosts().filter(p=>!p.archive);
 const menu=document.querySelector('.rtitle h2');
 if(menu)menu.textContent='宏观简报';
 const bar=document.querySelector('#feedfilter');
 if(bar)bar.insertAdjacentHTML('afterbegin',tag('简报','briefMode','',!fileModeBrief,'按投资问题看简报')+tag('资料','rawMode','',fileModeBrief,'全部资料与原始出处'));
 for(const el of document.querySelectorAll('button[data-v="feed"]'))el.textContent='宏观简报';
 const status=document.querySelector('#status b');
 if(status&&until===latest)status.textContent='安牛宏观简报';
 const top=document.querySelector('#status .extra');
 if(top)top.textContent='　'+brief.length+' 条分析　·　收录至 '+(compact(brief[0]?.d)||'—')+'　·　各市场按当地收盘日';
}
function briefingRows(rows){
 if(fileModeBrief||pstar||notes!=='all'||pday||exactGroup||$('query').value||$('source').value)return rows;
 const used=new Set();
 return rows.filter(p=>{
  if(p.archive)return false;
  const key=p.theme;
  if(!key)return true;
  if(used.has(key))return expanded===p.id;
  used.add(key);return true;
 });
}
function briefReadout(p){
 if(p.archive)return '';
 const group=p.g?.length&&until>p.d?snapshotGroup(until,p.g):null;
 const bits=(group?.rows||[]).filter(t=>t.n&&t.x!=null&&t.pos!=null).slice(0,3);
 const watch=bits.map(r=>esc(r.name)+'　'+Math.round(r.pos*r.n/100)+'/'+r.n+' 涨　超额 '+pct(r.x,2,' 个百分点')).join('<br>');
 const isNew=group&&group.date>p.d;
 const earlier=p.theme?activePosts().filter(q=>!q.archive&&q.theme===p.theme&&q.id!==p.id&&(q.d+q.time<p.d+p.time||q.d+q.time===p.d+p.time&&posts.indexOf(q)>posts.indexOf(p))):[];
 const prior=earlier[0];
 const trace=prior?'<details class="bn-trace"><summary>回看前次判断 · '+compact(prior.d)+'　'+earlier.length+' 条</summary>'+earlier.map(q=>'<p><b>'+compact(q.d)+'　'+esc(q.title)+'</b><br>'+esc(q.brief)+'</p>'+tag('回放当日','asof',q.d,false,'截止到 '+q.d)).join('')+'</details>':'';
 const result=bits.length===1&&isNew?(bits[0].x>0&&bits[0].pos>50?'跑赢市场，多数成分股上涨':bits[0].x<0&&bits[0].pos<50?'多数下跌，表现落后市场':'强度与上涨家数未同时达标'):'';
 const end=group?.date;
 const later=group&&end>p.d&&p.g?.length?tag('查 '+compact(end)+' 成分','bnEnd',p.id,false,'查看截止日成分股表现'):'';
 const viewDates=bits.length?'<div class="bn-after"><b>'+compact(end)+(isNew?' 后续':' 当日')+' · 沪深等权</b><br>'+watch+(result?'<br>'+result:'')+later+'</div>':'';
 const line=progressAt(p);
 return '<p class="bn-check"><b>安牛验证</b>　'+esc(p.note)+'</p>'+
 (isNew?viewDates:'')+line+trace;
}
function progressAt(p){
 const ids=[...p.x,...p.r].filter(i=>!isYield(i)).slice(0,4);
 if(ids.length<2||!p.base||p.d>=until||p.g?.length)return '';
 const at=ids.map(i=>series(i)),dates=at[0].map(v=>v[0]).filter(d=>at.every(s=>s.some(v=>v[0]===d)));
 const prior=dates.filter(d=>ids.every(i=>d<=(S(i).late?preceding(p.d):p.d))).at(-1),last=dates.at(-1);
 if(!prior||!last||last<=prior)return '';
 const detail=at.map((s,j)=>esc(short(ids[j]))+' '+asPct(100*(s.find(v=>v[0]===last)[4]/s.find(v=>v[0]===prior)[4]-1))).join('　');
 return '<div class="bn-after"><b>后续 · '+showD(prior)+' 至 '+showD(last)+' 共同收盘日</b><br>'+detail+'</div>';
}
function briefWindow(p){
 const ar=[...p.x,...p.r].slice(0,4);
 if(ar.length<2||!p.base)return;
 const match=ar.map(i=>series(i).map(v=>v[0]));
 if(match.every(s=>s.includes(p.base))){
  baseDay=p.base;
  const pts=match[0].filter(d=>d>=p.base&&match.every(s=>s.includes(d))).length;
  if(pts<=10)zoom=10;
  else if(pts<=20)zoom=20;
 }
}
document.querySelector('#right')?.insertAdjacentHTML('afterbegin','<style>.bn-trace{margin-top:8px;font-size:12px;color:var(--mid)}.bn-trace summary{cursor:pointer;color:var(--blue)}#feed .bn-trace p{font-size:12px;margin-top:6px}.bn-trace button,.bn-after button{color:var(--blue);padding:2px 4px;font-size:12px}#feedfilter{flex-wrap:wrap;gap:2px}#feedfilter button{padding:4px 5px}#feed .entry h3{font-size:15px;line-height:1.48;margin:3px 0 6px}#feed .entry .bn-check{margin-top:8px;border-left:2px solid var(--blue);padding-left:9px;line-height:1.62;font-size:12.5px;color:var(--ink)}#feed .bn-check b,#feed .bn-after b{color:var(--blue);font-weight:600}#feed .entry .meta{margin-top:8px;flex-wrap:wrap}#feed .entry .bn-after{background:var(--s);border-radius:5px;padding:6px 9px;margin-top:8px;font-size:12px;line-height:1.65;color:var(--mid)}#feed .entry .bn-raw{font-size:11.5px;color:var(--soft)}#feed .chips{gap:4px}#feed .bn-proof{color:var(--blue);font-weight:550}#feed .entry .meta button{padding:3px}#feed .chips button{padding-inline:5px}@media(min-width:1300px){main{grid-template-columns:clamp(235px,20vw,321px) minmax(0,1fr) clamp(385px,30vw,535px)}}@media(min-width:991px) and (max-width:1299px){main{grid-template-columns:222px minmax(0,1fr) 348px}}@media(max-width:989px){.rtitle{height:39px;padding-top:6px;padding-bottom:6px}}</style>');
`;

// R6 presentation adapter. Activate only on the original, unmodified panel.
// One edition for both paths. No post contents, prices, portfolios, or credentials here.
const briefEdits=[
 [
  "const {items,posts,asof:latest,min}=db, firstnote=posts.at(-1)?.d||latest;",
  briefPanel.trimEnd()
 ],
 [
  "tag('全部','allNotes','',notes==='all'&&!pday&&!pstar&&!$('query').value&&!$('source').value)+",
  ""
 ],
 [
  "tag('直接提及 '",
  "tag('提及 '"
 ],
 [
  "$('starFeed').innerHTML=icon",
  "briefControls();$('starFeed').innerHTML=icon"
 ],
 [
  "$('ncount').textContent=arr.length",
  "arr=briefingRows(arr);$('ncount').textContent=arr.length"
 ],
 [
  "case 'allNotes':filtersOff();",
  "case 'briefMode':case 'rawMode':case 'allNotes':fileModeBrief=a==='rawMode';filtersOff();"
 ],
 [
  "    <div class=\"meta\"><span class=\"src ",
  "    ${p.archive?'<span class=\"bn-raw\">资料留存</span>':''}<h3>${esc(p.title)}</h3><p>${esc(p.brief)}</p>${briefReadout(p)}\n    <div class=\"meta\"><span class=\"src "
 ],
 [
  "    <h3>${p.title}</h3><p>${p.brief}</p>",
  "    <div class=\"chips\">${tag(active?'收起依据':'依据与出处','read',p.id,false,'原话与出处','bn-proof')}${p.g.length&&!p.archive?tag('查'+p.g.slice(0,2).map(esc).join(' / '),'seegrp',p.id,false,'查看沪深分组及成分股','direct'):''}</div>"
 ],
 [
  "<div class=\"chips\">${p.x.map",
  "${arts.length?`<div class=\"chips\">${p.x.map"
 ],
 [
  "'同图','bundle'",
  "'检验走势','bundle'"
 ],
 [
  "tag(active?'收起':'看依据','read',p.id,false,'查看来源和限定','action')}</div>",
  "''}</div>`:''}"
 ],
 [
  "<b>对照时留意</b><p>${p.note}</p>",
  "${p.archive?'<b>记录备注</b><p>'+esc(p.note)+'</p>':''}"
 ],
 [
  "bundle([...p.x,...p.r]);showEntry(p);tab='heat';",
  "bundle([...p.x,...p.r]);briefWindow(p);showEntry(p);tab='heat';"
 ],
 [
  "case 'seegrp':if(p){showEntry(p);lower(true);pane('chart')}break;",
  "case 'seegrp':if(p){showEntry(p);view(false,true);pane('chart')}break;"
 ],
 [
  "case 'seegrp':if(p){showEntry(p);view(false,true);pane('chart')}break;",
  "case 'bnEnd':if(p){showEntry(p);gdate=until;view(false,true);pane('chart')}break;\n case 'seegrp':if(p){showEntry(p);view(false,true);pane('chart')}break;"
 ],
 [
  "pane('chart');view(true);",
  "const front=briefingRows(activePosts()).find(p=>p.x.length+p.r.length>=2);\nif(front){bundle([...front.x,...front.r]);briefWindow(front)}\npane('chart');view(true);"
 ],
 [
  "比较仅取共同交易日，从可见首日收盘算累计变动。",
  "比较仅取共同交易日。简报中的检验走势优先使用文中基准日，其他对照默认从可见首日算起。"
 ],
 [
  "日历按摘记条目计数。",
  "简报按问题合并，点击资料、日期、收藏或使用搜索可回看所有摘记。安牛验证与后续是基于本站行情的解读，验证条件由编辑设定。后续随回放日变化。日历按摘记条目计数。"
 ],
 [
  "if(el.disabled||ev.target.closest('a'))return;",
  "if(el.disabled||ev.target.closest('a,summary')||a==='read'&&ev.target.closest('.bn-trace'))return;"
 ],
 [
  "p.g.slice(0,2).map(esc).join(' / ')",
  "p.g.slice(0,3).map(esc).join(' / ')"
 ]
];
const renderBrief=(source,edits)=>{
 if(!edits||source.includes('/*md-brief-v1*/'))return source;
 const start=source.indexOf('function mountMacro(document,db,api){');
 if(start<0||source.indexOf('function mountMacro(document,db,api){',start+1)>=0)return source;
 const last=source.indexOf('return {\n open(d,name){',start);
 if(last<0)return source;
 let section=source.slice(start,last);
 for(const [from,to] of edits){
  const at=section.indexOf(from);
  if(at<0||section.indexOf(from,at+1)>=0)return source;
  section=section.slice(0,at)+to+section.slice(at+from.length);
 }
 return source.slice(0,start)+section+source.slice(last);
};
const applyBrief=String.raw`(source,edits)=>{
 if(!edits||source.includes('/*md-brief-v1*/'))return source;
 const start=source.indexOf('function mountMacro(document,db,api){');
 if(start<0||source.indexOf('function mountMacro(document,db,api){',start+1)>=0)return source;
 const last=source.indexOf('return {\n open(d,name){',start);
 if(last<0)return source;
 let section=source.slice(start,last);
 for(const [from,to] of edits){
  const at=section.indexOf(from);
  if(at<0||section.indexOf(from,at+1)>=0)return source;
  section=section.slice(0,at)+to+section.slice(at+from.length);
 }
 return source.slice(0,start)+section+source.slice(last);
}`;
// K navigation v1. Apply as a unit only to compatible R6 programs.
// No change to the immutable release, user storage or publication protocol.
const navEdits=[
 [String.raw`    const x=await unpack([f])
    for(const q of stocks)if(cfg.shards[cfg.shardOf[q.rank]]===f)required(typeof x[q.k]==='string')`,
  String.raw`    const x=await readK(f)
    readyK.delete(f)`],
 [" function requireSeries(list){",
  String.raw` /* md-nav-v1 */
 // Within this document and snapshot only. Speculative reads never evict
 // a displayed group or change the state seen by market replay.
 const readyK=new Map(),flyingK=new Set()
 const keyK=q=>cfg.shards[cfg.shardOf[q.rank]]
 let targets=[],lastQ,step=0,planTimer,hoverTimer,hoverFile,guardK
 function canWarm(){
   const net=navigator.connection
   return !included&&!document.hidden&&!net?.saveData&&!/2g$/.test(net?.effectiveType||'')
 }
 function readK(f){
   if(readyK.has(f))return Promise.resolve(readyK.get(f))
   return once('read:'+f,async()=>{
    const x=await unpack([f])
    for(const q of stocks)if(keyK(q)===f)required(typeof x[q.k]==='string')
    return x
   })
 }
 function pumpK(){
   if(!targets.length||!canWarm()||!guardK?.())return
   if(queued.length||busy>=4){clearTimeout(planTimer);planTimer=setTimeout(pumpK,100);return}
   while(targets.length&&flyingK.size<3){
    const f=targets.shift()
    if(!f||jobs.has(f)||flyingK.has(f)||readyK.has(f)||records.has(f))continue
    flyingK.add(f)
    readK(f).then(x=>{
      if(!records.has(f)&&!jobs.has(f)){
       readyK.set(f,x)
       if(readyK.size>5)readyK.delete(readyK.keys().next().value)
      }
    },()=>{}).finally(()=>{flyingK.delete(f);pumpK()})
   }
 }
 function stopK(){
   targets=[];guardK=null;lastQ=null;step=0;hoverFile=null
   clearTimeout(planTimer);clearTimeout(hoverTimer)
 }
 function overK(q){
   clearTimeout(hoverTimer)
   hoverFile=q&&keyK(q)
   if(!hoverFile||!canWarm()||!guardK?.()||records.has(hoverFile)||readyK.has(hoverFile))return
   hoverTimer=setTimeout(()=>{targets.unshift(hoverFile);pumpK()},260)
 }
 function followK(q,near,visible,known){
   const f=keyK(q)
   let via=records.has(f)||known?'本页已载入':readyK.has(f)?'已预读':flyingK.has(f)?'预读中接续':'按需读取'
   if(readyK.has(f)){
    records.set(f,readyK.get(f));readyK.delete(f);revision++
    if(records.size>14)records.delete(records.keys().next().value)
   }
   if(lastQ===q&&guardK?.())return via
   const dir=lastQ&&near(-1)===lastQ?1:lastQ&&near(1)===lastQ?-1:0
   const first=!lastQ,steady=dir&&dir===step
   stopK();lastQ=q;step=dir;guardK=visible
   if(canWarm()&&(dir||first)){
    const look=steady?3:2
    for(let i=1;i<=look;i++){
     const v=near(i*(step||1))
     if(v)targets.push(keyK(v))
    }
    // Let the selection start first. Fast jumps replace the old plan.
    planTimer=setTimeout(pumpK,dir?115:185)
   }
   return via
 }
 function requireSeries(list){`],
 ["function cancel(){clock++;",
  "function cancel(){stopK();clock++;"],
 ["return {begin,raw,loaded,short,requireSeries,history,scan,recent,days,bind,loading,wait,cancel,",
  "return {begin,raw,loaded,short,requireSeries,history,scan,recent,days,bind,loading,wait,cancel,followK,overK,stopK,"],
 ["function detail(fresh){",
  String.raw`let kTiming=null
if(inBrowser){
 document.addEventListener('pointerover',e=>{
  const el=e.target.closest?.('#list .stock[data-k]')
  if(el&&!el.contains(e.relatedTarget))R6.overK(by.get(el.dataset.k))
 })
 document.addEventListener('pointerout',e=>{
  const el=e.target.closest?.('#list .stock[data-k]')
  if(el&&!el.contains(e.relatedTarget))R6.overK(null)
 })
}
function previewK(d,q,i){
 const note=d.firstElementChild,a=q._last
 if(!a?.length||!note)return
 const block=document.createElement('div')
 block.dataset.kPreview=code(q);block.className='pad'
 const back=watch5.backButton()+(view===0&&bridge?'<button data-m="back" class="backTape">'+I('back',14)+'大盘</button>':view===3?iconBtn('back','gridBack','返回对照','border gridBack'):'')
 const prev=sym('left','上一只','data-do="prev" '+(i<=0?'disabled':''),'','border')
 const next=sym('right','下一只','data-do="next" '+(i+1>=rows.length?'disabled':''),'','border')
 block.innerHTML='<div class="detailTop"><div class="identity"><strong style="font-size:var(--type-heading)">'+esc(q.n)+'</strong><span class="code">'+code(q)+'</span></div><div class="nt">'+back+'<small class="optional">'+(i+1)+' / '+rows.length+'</small>'+prev+next+'</div></div><div id="kRecentRow" style="font-size:var(--type-caption);margin:14px 0"></div><canvas aria-label="近期日 K 预览" style="width:100%;display:block;height:clamp(215px,46vh,580px)"></canvas>'
 note.textContent='近 '+a.length+' 根预览 · 正在读取完整日 K'
 note.style.cssText='color:var(--sub);font-size:var(--type-caption);padding:9px;text-align:center'
 note.className=''
 block.append(note);d.append(block)
 readout(q,q.i,'kRecentRow',false)
 const {W,H,ln,candle,ink,rect}=painter(block.querySelector('canvas'))
 if(W<120)return
 const lo=Math.min(...a.map(r=>r[4])),hi=Math.max(...a.map(r=>r[3]))
 const dx=(W-76)/Math.max(12,a.length),range=Math.max(1,hi-lo),top=H*.73
 const y=v=>18+(top-30)*(hi-v)/range,m=Math.max(1,...a.map(r=>r[5]))
 for(let j=0;j<=3;j++){
  const v=hi-(hi-lo)*j/3
  ln(2,y(v),W-64,y(v),grid,1);ink(px(Math.round(v)),W-60,y(v))
  if(hi===lo)break
 }
 a.forEach((r,j)=>{
  const x=6+dx*(j+.5),h=r[5]/m*(H-top-28)
  candle(r,x,y,dx)
  rect(x-dx*.28,H-21-h,dx*.56,h,r[2]>=r[1]?red:green)
 })
 ink(D[a[0][0]],6,H-8);ink(D[a.at(-1)[0]],W-65,H-8,muted,12,'right')
}
function detail(fresh){`],
 [String.raw` if(q&&!R6.loaded(q)){
  plot=null
  return R6.loading('detail',R6.requireSeries([q]),()=>detail(true),q.n+' · 日 K',()=>current===q&&view!==1&&!inGrid())
 }`,
  String.raw` if(q){
  const i=rows.indexOf(q),visible=()=>current===q&&view!==1&&!inGrid()&&!d.hidden
  const known=kCache.has(q.k)
  const via=R6.followK(q,n=>rows[i+n],visible,known)
  if(!kTiming||kTiming.q!==q)kTiming={q,via,t:performance.now()}
  if(!known&&!R6.loaded(q)){
   plot=null
   R6.loading('detail',R6.requireSeries([q]),()=>detail(true),q.n+' · 日 K',visible)
   previewK(d,q,i)
   return
  }
 }else{R6.stopK();kTiming=null}`],
 ["plot=$('plot');ribbon(q);cardFoot(q);wireChart();chartMenus();syncRiskUI();fitWorkChart();draw()",
  String.raw`plot=$('plot');ribbon(q);cardFoot(q);wireChart();chartMenus();syncRiskUI();fitWorkChart();draw()
 if(kTiming&&kTiming.q===q){
  d.querySelector('h1').title='日 K '+kTiming.via+' · '+Math.round(performance.now()-kTiming.t)+' ms'
  kTiming=null
 }`],
 ["  const held=state.sel,day6=idx,need=R6.requireSeries([qOf(held)])",
  String.raw`  const held=state.sel,day6=idx,kpos=hits.findIndex(h=>h.id===held)
  if(kpos>=0)R6.followK(qOf(held),n=>hits[kpos+n]&&qOf(hits[kpos+n].id),()=>view===1&&held===state.sel&&day6===idx)
  const need=R6.requireSeries([qOf(held)])`]
];
const renderNav=(source,edits,extra=false)=>{
 if(!edits||!extra&&source.includes('/* md-nav-v1 */'))return source;
 let next=source;
 for(const [from,to] of edits){
  const at=next.indexOf(from);
  if(at<0||next.indexOf(from,at+1)>=0)return source;
  next=next.slice(0,at)+to+next.slice(at+from.length);
 }
 return next;
};
const privateBootstrap=String.raw`// Private view only. The browser receives this configuration after live authorization.
((cfg,edition) => {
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
      if(!file.startsWith("ui"))report.local++;
    }else{
      const response=await nativeFetch(input,options);
      if(!response.ok||response.status!==200)return response;
      body=await response.arrayBuffer();
      stoppedBy(signal);
      if(!await matches(body,meta))throw new Error('行情分块校验失败，请刷新重试');
      if(!file.startsWith("ui")){report.network++;report.bytes+=body.byteLength}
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
        const [response,addon]=await Promise.all([template,readPart('/api/md/desk-tools/'+cfg.adapter.sha,'ui-extra',cfg.adapter)]);
        if(!addon.ok)throw Error('tools unavailable');
        if(!response.ok||stopped)throw Error('application unavailable');
        const text=await response.text();
        if(!text.includes('<!--MD_SESSION-->')||stopped)throw Error('unexpected application');
        const doc=new DOMParser().parseFromString(text,'text/html');
        const scripts=[...doc.querySelectorAll('script')];
        if(scripts.length!==1||scripts[0].src||!scripts[0].textContent.includes('window.mdStart='))throw Error('unexpected format');
        const adapterBytes=await addon.arrayBuffer();
        const patch=await new Response(new Blob([adapterBytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json();
        const adapt=(source,edits,extra=false)=>{
 if(!edits||!extra&&source.includes('/* md-nav-v1 */'))return source;
 let next=source;
 for(const [from,to] of edits){
  const at=next.indexOf(from);
  if(at<0||next.indexOf(from,at+1)>=0)return source;
  next=next.slice(0,at)+to+next.slice(at+from.length);
 }
 return next;
};
        const source=adapt(adapt(adapt(edition?edition(scripts[0].textContent,patch.brief):scripts[0].textContent,patch.first),patch.intra),patch.nav);
        let updated=source;
        for(const group of patch.more)updated=adapt(updated,group,true);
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
        script.textContent=updated;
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

// Only strip indentation and full-line comments from this static, template-free bootstrap.
const compactBootstrap=privateBootstrap.replace(/^[ \t]*\/\/[^\n]*/gm,'').replace(/^[ \t]+/gm,'');
// Pack only the trusted, constant bootstrap. Keep session data in the original
// per-view script, separate from program bytes. No additional network request.
const bootCode=brief=>gzipSync('"use strict";'+compactBootstrap+'(document.currentScript.settings,'+(brief?applyBrief:'null')+');',{level:9}).toString('base64');
const fastBoot=[bootCode(false),bootCode(true)];
function launchDesk(settings,encoded){
 document.currentScript?.remove();
 (async()=>{
  try{
   const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
   const text=await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
   const tag=document.createElement('script');
   tag.settings=settings;tag.textContent=text;
   document.head.append(tag);tag.remove();delete tag.settings
  }catch{location.replace('/api/md/view?full=1')}
 })()
}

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
 const cfg=safe({release:rel,scope,key,files,template,adapter:template?(canRead?fullAdapter:plainAdapter):null});
 const bootstrap=template?
   '<script>('+launchDesk.toString()+')('+cfg+',"'+fastBoot[+canRead]+'");</script>':
   '<script>'+compactBootstrap+'('+cfg+',null);document.currentScript?.remove();</script>';
 const meta=canRead?'<script>window.MD_MACRO_META='+safe(manifest[MACRO].access.meta)+';</script>':'';
 const scripts=storageScript(rel,sess,values)+meta+bootstrap;
 if(canRead&&!template)html=renderBrief(html,briefEdits);
 if(!template){
  html=renderNav(renderNav(renderNav(html,firstEdits),intraEdits),navEdits);
  for(const group of extraPatches(canRead))html=renderNav(html,group,true);
 }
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
 const html=fast?fastView:await readAsset(s,rel,'index.html',manifest?.['index.html'],'text');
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
// Intraday archives do not share a pointer, retention marker or price series with formal releases.
const INTRA='intraday-v1/', slotNames=['09:45','10:00','10:15','10:30','10:45','11:00','11:15','11:30','13:15','13:30','13:45','14:00','14:15','14:30','14:40','14:45'];
const digestOK=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const intradayError=(reason,status=422)=>{throw Object.assign(Error(reason),{intraday:true,status})};
function checkSnapshot(x){if(!x)intradayError('invalid_snapshot')}
const cnTime=n=>new Date(n+28800000).toISOString().slice(0,-1)+'+08:00';
function stamp(v){
 checkSnapshot(typeof v==='string'&&/^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?\+08:00$/.test(v));
 const n=Date.parse(v);checkSnapshot(Number.isFinite(n)&&cnTime(n).slice(0,19)===v.slice(0,19));return n
}
function verifySnapshot(q){
 checkSnapshot(q?.schema===1&&q.kind==='intraday_snapshot'&&q.source==='Tencent Finance qt.gtimg.cn'&&q.ready===true&&
  /^20\d\d-\d\d-\d\d$/.test(q.date)&&slotNames.includes(q.scheduled_slot)&&/^20\d\d-\d\d-\d\d$/.test(q.formal_baseline)&&q.formal_baseline<q.date);
 const slot=stamp(q.date+'T'+q.scheduled_slot+':00+08:00'),begin=stamp(q.capture_started),end=stamp(q.capture_finished);
 checkSnapshot(![0,6].includes(new Date(slot+28800000).getUTCDay())&&begin>=slot&&begin<=slot+900000&&end>=begin&&end<=slot+1200000&&end<=Date.now()+5000);
 checkSnapshot(Number.isInteger(q.expected)&&q.expected>=4500&&q.expected<=6500&&Array.isArray(q.rows)&&Array.isArray(q.missing)&&
   Array.isArray(q.batch_errors)&&q.received===q.rows.length&&q.received+q.missing.length===q.expected&&q.received>=.99*q.expected&&
   q.units?.price==='CNY'&&q.units?.pct==='percent vs source previous close'&&q.units?.source_volume_raw==='Tencent field 6, unconverted'&&q.units?.source_amount_raw==='Tencent field 37, unconverted');
 const pool=new Set(),counts=Object.create(null),positive=x=>Number.isFinite(x)&&x>0,natural=x=>Number.isFinite(x)&&x>=0;
 function add(k){checkSnapshot(typeof k==='string'&&/^(sh60|sh68|sz00|sz30)\d{4}$/.test(k)&&!pool.has(k));pool.add(k)}
 let first='',last='',up=0,flat=0,down=0;
 for(const k of q.missing)add(k);
 for(const r of q.rows){
  checkSnapshot(r&&typeof r.n==='string'&&r.n.length>0&&r.n.length<=60&&positive(r.price)&&positive(r.prev_close)&&natural(r.source_volume_raw)&&
    (r.source_amount_raw===null||natural(r.source_amount_raw))&&[r.open,r.low,r.high].every(x=>x===null||Number.isFinite(x))&&
    Number.isFinite(r.pct)&&Math.abs(r.pct-100*(r.price/r.prev_close-1))<.000051);
  add(r.k);const t=stamp(r.source_time);checkSnapshot(t<=end+120000);
  const state=!r.source_time.startsWith(q.date)?'stale_date':/ST|退/i.test(r.n)?'risk_warning':
   !r.source_volume_raw&&!r.open&&!r.high&&!r.low?'no_trade_observed':
   !positive(r.open)||!positive(r.high)||!positive(r.low)||Math.min(r.price,r.open)<r.low||Math.max(r.price,r.open)>r.high?'invalid_ohlc':
   t<slot-480000?'stale_time':'fresh';
  checkSnapshot(r.status===state);counts[state]=(counts[state]||0)+1;
  if(state==='fresh'){
   if(!first||r.source_time<first)first=r.source_time;
   if(!last||r.source_time>last)last=r.source_time;
   if(r.pct>0)up++;else if(r.pct<0)down++;else flat++;
  }
 }
 checkSnapshot(counts.fresh>0&&counts.fresh+(counts.no_trade_observed||0)>=.97*q.expected&&q.statuses&&
   Object.keys(q.statuses).length===Object.keys(counts).length&&Object.keys(counts).every(k=>q.statuses[k]===counts[k]));
 return {pool,stats:{first,last,up,flat,down,counts}}
}
const unpackSnap=(b,limit=4000000)=>JSON.parse(gunzipSync(b,{maxOutputLength:limit}).toString('utf8'));
async function sealedBytes(s,key,bytes){
 const hash=sha(bytes),old=await get(s,key,'arrayBuffer');
 if(!old)await s.set(key,bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length));
 const b=old||await get(s,key,'arrayBuffer');
 if(!b||b.byteLength!==bytes.length||sha(Buffer.from(b))!==hash)intradayError('readback_failed',503);
 return hash
}
// Freeze group membership once per distinct universe. Resolve prior formal refs before GC.
async function snapBasis(s,q,pool,sameDay){
 let basis,hash;
 if(sameDay){
  if(sameDay.formal!==q.formal_baseline)intradayError('baseline_changed',409);
  hash=sameDay.basis;const b=await get(s,INTRA+'basis/'+hash,'arrayBuffer');
  if(!b||sha(Buffer.from(b))!==hash)intradayError('missing_basis',503);
  basis=unpackSnap(b);
 }else{
  const rel=(await get(s,'current'))?.release;
  if(!relOK(rel)||rel.slice(1,9)!==q.formal_baseline.replaceAll('-',''))intradayError('baseline_changed',409);
  const m=await loadManifest(s,rel);
  if(!m||!fastCompatible(m))intradayError('formal_not_ready',409);
  async function bundle(key){
   const names=Object.keys(m).filter(n=>n.startsWith(key+'-')).sort();
   if(!names.length||names.length>6)intradayError('formal_incomplete',409);
   const parts=await Promise.all(names.map(async(n,i)=>{
    if(n!==key+'-'+String(i).padStart(2,'0')+'.bin')intradayError('formal_gap',409);
    const b=await readAsset(s,rel,n,m[n],'arrayBuffer');
    if(!b||b.byteLength!==m[n].size||sha(Buffer.from(b))!==m[n].sha)intradayError('formal_readback',503);
    return Buffer.from(b)
   }));
   return unpackSnap(Buffer.concat(parts),32000000)
  }
  // Keep the formal startup data server-side. Never write intraday quotes to brief/hot.
  const stocks=await bundle('brief').then(b=>{
   if(b.D?.at(-1)!==q.formal_baseline)intradayError('formal_date',409);
   return b.S.map(x=>[x.k,x.n])
  });
  const {codes,groups,date}=await bundle('hot');
  if(date!==q.formal_baseline||stocks.length!==codes?.length||stocks.some(([k],i)=>k!==codes[i])||
    !groups?.length||!groups.every(([t,n,ids])=>['b','t'].includes(t)&&typeof n==='string'&&Array.isArray(ids)&&
     new Set(ids).size===ids.length&&ids.every(i=>Number.isInteger(i)&&i>=0&&i<stocks.length)))intradayError('formal_groups',409);
  basis={stocks,groups}
 }
 if(basis.stocks.length!==pool.size||basis.stocks.some(([k])=>!pool.has(k))||new Set(basis.stocks.map(r=>r[0])).size!==pool.size)intradayError('pool_mismatch',409);
 if(!hash){
  const buf=gzipSync(JSON.stringify(basis));
  hash=await sealedBytes(s,INTRA+'basis/'+sha(buf),buf)
 }
 return hash
}
const dayKey=d=>INTRA+'day/'+d;
const dateKey=/^20\d\d-\d\d-\d\d$/;
async function snapshotIndex(s,date){
 const dates=(await get(s,INTRA+'dates'))||[];
 const day=date||dates[0];
 if(date&&(!dateKey.test(date)||!dates.includes(date)))return resp({ok:false},404);
 const slots=day?await get(s,dayKey(day)):[];
 if(!slots)intradayError('index_unavailable',503);
 const current=(await get(s,'current'))?.release,formal=relOK(current)?current.slice(1,5)+'-'+current.slice(5,7)+'-'+current.slice(7,9):null;return resp({ok:true,schema:1,formal,dates,slots,serverTime:cnTime(Date.now())})
}
async function readSnapshot(s,p,url,method){
 if(p.length===1)return snapshotIndex(s,url.searchParams.get('date'));
 // No executable payloads in the archive.
 if(p.length===3&&['data','basis'].includes(p[1])&&digestOK(p[2])){
  const b=await get(s,INTRA+p[1]+'/'+p[2],'arrayBuffer');
  if(!b)return resp({ok:false},404);
  if(sha(Buffer.from(b))!==p[2])return resp({ok:false},503);
  return resp(method==='HEAD'?null:b,200,'application/octet-stream',{'Content-Length':String(b.byteLength),'X-Content-SHA256':p[2]})
 }
 return resp({ok:false},404)
}
// Single Dot writer, same serialization contract as admin/activate. The small per-day
// ledger is committed last. Identical retries also repair a lost new-date pointer.
async function putSnapshot(req,s){
 if(Number(req.headers.get('content-length')||0)>524288)return resp({ok:false},413);
 const bytes=Buffer.from(await req.arrayBuffer());
 if(bytes.length<24||bytes.length>524288)return resp({ok:false},413);
 const hash=sha(bytes);
 if(!eq(req.headers.get('x-content-sha256'),hash))return resp({ok:false,reason:'digest'},400);
 let q;try{q=unpackSnap(bytes)}catch{return resp({ok:false,reason:'gzip_json'},400)}
 const {pool,stats}=verifySnapshot(q),id=q.date+'-'+q.scheduled_slot.replace(':',''),key=dayKey(q.date);
 const [dates,day]=await Promise.all([get(s,INTRA+'dates'),get(s,key)]);
 if(dates?.includes(q.date)&&!day)intradayError('index_unavailable',503);
 const prior=day||[],match=prior.find(r=>r.id===id);
 if(match&&hash!==match.sha)intradayError('slot_sealed',409);
 let item=match;
 if(!match){
  const basis=await snapBasis(s,q,pool,prior[0]);
  await sealedBytes(s,INTRA+'data/'+hash,bytes);
  item={id,slot:q.scheduled_slot,date:q.date,sha:hash,size:bytes.length,formal:q.formal_baseline,basis,
    begin:q.capture_started,end:q.capture_finished,expected:q.expected,received:q.received,...stats,committed:cnTime(Date.now())};
  await s.setJSON(key,[...prior,item].sort((a,b)=>a.id.localeCompare(b.id)));
 }
 const saved=await get(s,key);
 if(!saved?.some(r=>r.id===id&&r.sha===hash)||prior.some(r=>!saved.some(v=>v.sha===r.sha)))intradayError('readback_failed',503);
 if(!dates?.includes(q.date)){
  await s.setJSON(INTRA+'dates',[...dates||[],q.date].sort().reverse());
  if(!(await get(s,INTRA+'dates'))?.includes(q.date))intradayError('dates_readback',503)
 }
 return resp({ok:true,unchanged:!!match,item,serverTime:cnTime(Date.now())})
}
async function snapshotRoute(fn){
 try{return await fn()}catch(e){if(e.intraday)return resp({ok:false,reason:e.message},e.status);throw e}
}

// Intraday presentation adapters. Apply atomically, independently of macro and K navigation.
const intraEdits=[
 ["const {D,S}=window.SNAPSHOT,day=last(D),by=",String.raw`// Intraday values are presentation only. Never write to S, D, the study caches or daily tape.
const mdFeed=(()=>{
 let current=null,items=[],chosen='',follow=!location.hash.startsWith('#md?'),delay=0,lastCheck=0,timer,busy=false,seq=0,warning=''
 const times=['09:45','10:00','10:15','10:30','10:45','11:00','11:15','11:30','13:15','13:30','13:45','14:00','14:15','14:30','14:40','14:45'],remember=new Map()
 const china=ms=>new Date(ms+28800000).toISOString(),now=()=>Date.now()+delay,seconds=t=>t?.slice(11,19)||''
 const errors={missing:'缺失',no_trade_observed:'未见成交',stale_date:'旧行情',stale_time:'已过期',risk_warning:'风险警示',invalid_ohlc:'报价异常'}
 const show=(k)=>current?.quotes.get(k),stamp=()=>current?.item
 const txt=(t,v,unit='')=>v==null?'':t+v+unit
 const price=q=>{const v=show(q.k);return v?v.r==null?'':v.close.toFixed(2):px(q.z)}
 const percent=q=>{const v=show(q.k);return v?v.r==null?v.note:pc(v.r):pct(q)}
 const color=q=>{const v=show(q.k);return v?kls(v.r):q.live?kls(q.z-q.prev):'mid'}
 const title=q=>{
  const v=show(q.k);if(!v)return ''
  const r=v.raw
  return ' title="'+esc([r.source_time?.replace('T',' ').slice(0,19),v.note,v.r!=null?[txt('开 ',r.open),txt('高 ',r.high),txt('低 ',r.low),txt('昨收 ',r.prev_close),txt('成交 ',v.amt?.toFixed(2),' 亿')].filter(Boolean).join('　'):''].filter(Boolean).join('　'))+'"'
 }
 const caption=()=>{
  const a=stamp()
  return a?'行情 '+a.date.slice(5)+' '+a.slot+(chosen?' 固定':' 最新')+(warning?' · '+warning:''):(warning?day.slice(5)+' 收盘 · '+warning:day.slice(5)+' 收盘')
 }
 const detail=()=>{
  const a=stamp();if(!a)return ''
  return '北京时间　腾讯行情　采集 '+seconds(a.begin)+'–'+seconds(a.end)+'　有效来源 '+seconds(a.first)+'–'+seconds(a.last)+'　返回 '+a.received+'/'+a.expected+'　缺失 '+(a.expected-a.received)+'　'+Object.entries(a.counts).filter(([k])=>k!=='fresh').map(([k,v])=>errors[k]+' '+v).join('　')+'　仅有效报价参与统计。涨跌停按昨收和板幅估算，剔除上市前五日。'
 }
 const money=a=>{let total=0,count=0;for(const r of a)if(r.amt!=null){total+=r.amt;count++}return count?total:null}
 const mean=a=>a.length?a.reduce((v,r)=>v+r.r,0)/a.length:null
 function calculate(data,a,rawGroups,prev){
  const source=new Map(data.rows.map(r=>[r.k,r])),quotes=new Map(),tops=new Map(prev.list.filter(x=>x[1]>0).map(x=>[x[0],x[1]]))
  const values=S.map((q,id)=>{
   const raw=source.get(q.k)||{status:'missing'},r=raw.status==='fresh'?raw.pct:null
   const v={id,k:q.k,name:q.n,r,raw,close:r===null?null:raw.price,note:errors[raw.status]||'',amt:r!==null&&raw.source_amount_raw!=null?raw.source_amount_raw/10000:null}
   if(r!=null&&q.nbar>=5&&raw.source_volume_raw>0){
    const p=Math.round(raw.prev_close*100),gap=/^(sh68|sz30)/.test(q.k)?20:10
    const high=Math.floor((p*(100+gap)+50)/100),low=Math.floor((p*(100-gap)+50)/100),c=Math.round(raw.price*100)
    v.up=c===high;v.dn=c===low;v.touched=Math.round(raw.high*100)===high
    v.height=v.up?1+(tops.get(id)||0):0;v.broken=v.touched&&!v.up
   }
   quotes.set(q.k,v);return v
  })
  const valid=values.filter(v=>v.r!=null),ordered=valid.map(v=>v.r).sort((a,b)=>a-b),n=valid.length
  if(n!==a.counts.fresh||quotes.size!==data.expected||source.size!==a.received||data.rows.some(v=>!by.has(v.k)))throw Error('pool')
  const market={n,red:a.up,green:a.down,mean:mean(valid),mid:(ordered[(n-1)>>1]+ordered[n>>1])/2,amt:money(valid),big:0,loss:0}
  const lists={up:[],dn:[],many:[],broken:[],prem:[],grad:[]}
  for(const v of valid){
   v.er=v.r-market.mean
   if(v.r>=5)market.big++
   if(v.r<=-5)market.loss++
   if(v.up)lists.up.push(v)
   if(v.dn)lists.dn.push(v)
   if(v.height>1)lists.many.push(v)
   if(v.broken)lists.broken.push(v)
   if(tops.has(v.id)){lists.prem.push(v);if(v.up)lists.grad.push(v)}
  }
  for(const k in lists)market[k]=lists[k].length
  market.high=Math.max(0,...lists.up.map(v=>v.height));market.prem=mean(lists.prem)
  market.br=market.up+market.broken?100*market.broken/(market.up+market.broken):null
  market.grad=lists.prem.length?100*lists.grad.length/lists.prem.length:null
  const groups=rawGroups.map(g=>{
   const f=g.ids.map(id=>values[id]).filter(v=>v.r!=null).sort((a,b)=>b.r-a.r||a.id-b.id)
   const ret=mean(f),n=f.length,m=money(f),cnt=k=>n?f.filter(x=>x[k]).length:null,share=market.amt&&m!=null?100*m/market.amt:null
   const avg=ids=>{const z=mean(ids.map(id=>values[id]).filter(v=>v?.r!=null));return z==null?null:z-market.mean}
   return {n,ret,x:n?ret-market.mean:null,pos:n?100*f.filter(v=>v.r>0).length/n:null,b:n?100*f.filter(v=>v.er>0).length/n:null,
    money:m,share,up:cnt('up'),dn:cnt('dn'),ht:n?Math.max(0,...f.map(v=>v.height||0)):null,
    hot:f.slice(0,3).map(v=>v.id),tail:f.slice(3).map(v=>v.id),avg}
  })
  return {item:a,quotes,groups,market,lists,values}
 }
 // Quotes use yuan, confirmed levels use the closing tape's units. Bridge through
 // the source's ex-date reference, not the nominal closing price of the prior day.
 function mark(q){
  const v=show(q.k)
  if(!v)return q.live?q.z:null
  if(v.r==null||!(q.z>0&&v.close>0&&v.raw.prev_close>0))return null
  return q.z*v.close/v.raw.prev_close
 }
 function provisional(q){
  const v=show(q.k),a=stamp(),r=v?.raw
  if(!a||a.date<=day||v?.r==null||r?.status!=='fresh'||!(q.z>0&&r.prev_close>0))return null
  const scale=q.z/r.prev_close,nums=[r.open,r.price,r.high,r.low]
  if(!nums.every(n=>Number.isFinite(n)&&n>0)||Math.max(nums[0],nums[1])>nums[2]||Math.min(nums[0],nums[1])<nums[3])return null
  // Tencent field 6 reports lots (cross-checked with Sina shares / 100).
  const vol=Number.isFinite(r.source_volume_raw)&&r.source_volume_raw>=0?r.source_volume_raw:0
  return {date:a.date,raw:r,row:[null,...nums.map(n=>n*scale),vol],pct:v.r}
 }
 function readK(t){
  const [_,o,c,h,l,v]=t.row
  $('ohlc').innerHTML='<b>'+t.date+' 盘中</b>　开 <b>'+px(o)+'</b>　高 <b>'+px(h)+'</b>　低 <b>'+px(l)+'</b>　现 <b class="'+kls(t.pct)+'">'+px(c)+'　'+pc(t.pct)+'</b>　量 '+v.toLocaleString('zh-CN')+' 手'
  $('ohlc').title='当日未收盘；图形按正式日 K 价格基准衔接，收盘结构不改变'
 }
 function drawdown(q){
  if(q.back==null)return null
  const v=show(q.k)
  if(!v)return -q.back
  const z=mark(q)
  return z==null?null:100-(100+q.back)*z/q.z
 }
 // Project only distance and the distance-only 'near' predicate. No new close,
 // OHLC, breakout, touch, duration or other daily confirmation is generated.
 function point(q,r,t=r.t){
  if(!current||t.n!==q.i)return t
  const z=mark(q),x=r.p[0],gap=z!=null&&x>0?100*(z-x)/x:null
  const dist=gap==null?null:Math.abs(gap),near=dist!=null&&dist<=1+1e-10
  let tags=t.tags
  if(near!==tags.includes('near')){
   tags=tags.filter(k=>k!=='near')
   if(near){tags.push('near');tags.sort((a,b)=>priority.indexOf(a)-priority.indexOf(b))}
  }
  return {...t,tags,first:tags[0],gap,dist,spot:true}
 }
 function hit(q,r){const t=point(q,r);return {r,t,points:t.tags,groups:[]}}
 function signed(t){
  if(t.gap==null)return '无有效报价'
  return (t.spot?'盘中 ':'')+(Math.abs(t.gap)<1e-10?(t.spot?'位于该位':'收在该位'):(t.gap>0?'高于':'低于')+' '+Math.abs(t.gap).toFixed(2)+'%')
 }
 function project(row,lists){
  const a=current.groups[row.j],v={...row,...a}
  const base=row.share,basePos=row.pos
  v.ds=a.share!=null&&base!=null?a.share-base:null
  v.dp=a.pos!=null&&basePos!=null?a.pos-basePos:null
  v.amt=base&&a.share!=null?(a.share/base):null
  if(lists){
   v.core=row.ok?a.avg(lists.core):null;v.lead=row.ok?a.avg(lists.lead):null
   v.major=a.avg(lists.major);v.rest=a.avg(a.tail)
   v.diff=v.core!=null&&v.lead!=null?v.core-v.lead:null
   v.mgap=v.major!=null&&v.lead!=null?v.major-v.lead:null
  }
  return v
 }
 async function read(path){
  const r=await fetch('/api/md/intraday'+path,{cache:'no-store',credentials:'same-origin',redirect:'error',signal:AbortSignal.timeout(16000)})
  if(!r.ok)throw Error(String(r.status))
  return r
 }
 async function frame(a){
  if(remember.has(a.sha))return remember.get(a.sha)
  const b=await (await read('/data/'+a.sha)).arrayBuffer()
  const h=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),x=>x.toString(16).padStart(2,'0')).join('')
  if(h!==a.sha)throw Error('hash')
  const data=await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).json()
  if(data.date!==a.date||data.scheduled_slot!==a.slot||data.formal_baseline!==day||data.rows.length!==a.received)throw Error('date')
  const v=RD.intraday(data,a)
  remember.set(a.sha,v);if(remember.size>2)remember.delete(remember.keys().next().value)
  return v
 }
 function report(){
  const a=stamp(),t=china(now()),due=times.filter(v=>v<=t.slice(11,16)).at(-1)
  if(follow&&!warning&&due&&t.slice(0,10)>day&&![0,6].includes(new Date(now()+28800000).getUTCDay())){
   const dt=now()-Date.parse(t.slice(0,10)+'T'+due+':00+08:00')
   if((a?.date===t.slice(0,10)&&a.slot<due)||(!a||a.date<t.slice(0,10))&&dt>=0&&dt<1200000)warning=due+' 待更新'
  }
  if(!macroActive){$('asof').textContent=caption();$('asof').title=detail()}
  const info=$('mdTime')
  if(info){info.textContent=a?seconds(a.begin)+'–'+seconds(a.end)+' 北京时间'+(warning?' · '+warning:''):warning;info.title=detail()}
 }
 function schedule(){
  clearTimeout(timer)
  if(document.hidden||!follow||busy||macroActive)return
  const ms=now(),date=china(ms).slice(0,10),wd=new Date(ms+28800000).getUTCDay()
  let wait=Date.parse(date+'T00:00:00+08:00')+86401000-ms
  if(wd!==0&&wd!==6&&date>day)for(const s of [...times,'15:30']){
   if(stamp()?.date===date&&stamp().slot>=s)continue
   const age=ms-Date.parse(date+'T'+s+':00+08:00')
   if(age<0){wait=Math.min(wait,2000-age);break}
   if(age<1200000)wait=Math.min(wait,age<300000?(s==='14:40'?15000:30000):90000)
  }
  timer=setTimeout(()=>update(),Math.max(2000,wait))
 }
 function redraw(){
  if(macroActive)return
  const el=document.activeElement,id=el?.id,txt=el?.selectionStart,pos=el?.selectionEnd
  if(view===1){if(deskMode!=='legacy'&&RD.selected()===day)RD.refreshIntra()}
  else{
   $('asof').textContent=caption()
   if(watch5.table)watch5.draw()
   else if(R6.scanned){
    // Reselect and re-sort against one verified frame, retaining the user's zoom and line.
    refreshQuoteView()
   }
  }
  if(id&&el&&!el.isConnected&&$(id)&&/^(INPUT|TEXTAREA)$/.test(el.nodeName)){
   $(id).focus({preventScroll:true});if(txt!=null)$(id).setSelectionRange(txt,pos)
  }
  report()
 }
 function suspend(){
  ++seq;follow=false;chosen='';busy=false;warning='';clearTimeout(timer);current=null
 }
 async function update(id){
  if(document.hidden||!id&&(!follow||busy||macroActive))return
  const n=++seq;busy=true;clearTimeout(timer);lastCheck=Date.now()
  if($('mdSlot'))$('mdSlot').value=current?chosen:'close'
  try{
   let a
   if(id)a=items.find(t=>t.id===id)
   else{
    const res=await (await read('')).json()
    if(n!==seq)return
    delay=Date.parse(res.serverTime)-Date.now()
    if(res.formal&&res.formal>day){follow=false;current=null;items=[];warning='已有新收盘，刷新查看';redraw();return}
    if(!res.slots.length||res.slots.at(-1).date<=day){
     warning='';if(current){current=null;items=[];chosen='';redraw()}else report()
     return
    }
    items=res.slots.filter(x=>x.formal===day&&x.date>day)
    a=items.at(-1)
    if(!a){warning='请刷新同步收盘版本';report();return}
   }
   if(!a)return
   if(!id&&current?.item.sha===a.sha&&!chosen){warning='';report();if($('mdSlot'))$('mdSlot').value='';return}
   const data=await frame(a)
   if(n!==seq)return
   current=data;chosen=id||'';warning='';redraw()
  }catch(e){
   if(n!==seq)return
   if(e.message==='401'){suspend();location.replace('/');return}
   follow=!chosen;warning='更新未完成';report()
   if($('mdSlot'))$('mdSlot').value=current?chosen:'close'
  }finally{if(n===seq){busy=false;schedule()}}
 }
 function choose(id){
  if(id==='close'){suspend();redraw();return}
  // Keep the time selector tied to the displayed values until the response is verified.
  if(busy){seq++;busy=false}
  follow=!id;update(id)
 }
 function resume(){if(follow&&!busy&&!document.hidden&&!macroActive&&Date.now()-lastCheck>45000)update();else schedule()}
 function start(){
  document.addEventListener('visibilitychange',resume)
  window.addEventListener('focus',resume)
  window.addEventListener('pageshow',e=>{if(e.persisted)resume()})
  const style=document.createElement('style')
  style.textContent='.bourse .headtools .datetag,.rdMode .headtools .datetag{display:inline-flex!important}#mdTime{display:none!important}#mdSlot{font-size:13px!important;font-weight:620;color:var(--blue);max-width:183px}#mdTime{font-size:12px;color:var(--sub)}#mdSlot option{color:var(--ink);background:var(--bg)}.mdSrc{font-size:12px;color:var(--sub);font-weight:450}#rdesk .rtoolbar .mdClose{font-size:12px;color:var(--sub)}#rdesk .mdFallback{font-size:12px;color:var(--sub)}#rdesk .rtoolbar .switcher:has(#mdSlot){gap:3px}#rdesk #mdSlot:focus{outline:1px solid var(--blue)}@media(max-width:750px){#rdesk #mdSlot{font-size:12px!important;padding:0 2px!important;width:118px;min-width:118px}#rdesk .switcher:has(#mdSlot){max-width:100%;flex-wrap:wrap}#rdesk .switcher:has(#mdSlot) #rDate{font-size:12px;width:112px}#mdTime{font-size:11px}.mdSrc{font-size:11px}}'
  document.head.append(style)
  update()
 }
 function menu(){
  if(!items.length)return ''
  const option=(k,n)=>'<option value="'+k+'"'+((current?chosen:'close')===k?' selected':'')+'>'+n+'</option>'
  return '<select id="mdSlot" aria-label="行情时间" title="'+esc(detail())+'">'+option('',items.at(-1).date.slice(5)+' '+items.at(-1).slot+' 最新')+items.map(a=>option(a.id,'固定 '+a.slot)).join('')+option('close',day.slice(5)+' 收盘')+'</select>'
 }
 function stock(q,where){
  const v=show(q.k),priceText=price(q),tone=color(q),ret=percent(q)
  const marker=' data-mdq="'+q.k+'" data-where="'+where+'"'+title(q)
  if(where==='quote')return '<div class="quote"'+marker+'><b>'+priceText+'</b><span class="'+tone+'">'+ret+'</span></div>'
  return '<div class="'+where+' '+tone+'"'+marker+'><b>'+priceText+'</b> <span>'+ret+'</span>'+'</div>'
 }
 return {start,show,stamp,mark,provisional,readK,drawdown,point,hit,signed,project,stock,caption,detail,calculate,menu,suspend,resume,choose,get data(){return current},get warning(){return warning}}
})()

const {D,S}=window.SNAPSHOT,day=last(D),by=`],
 ["initTheme()\nhookMacro()\nview=1\nrender(false)\nscheduleRailHeight()","initTheme()\nhookMacro()\nview=1\nrender(false)\nscheduleRailHeight()\nmdFeed.start()"],
 ["macroGeneration++;macroActive=false;","macroGeneration++;macroActive=false;queueMicrotask(mdFeed.resume);"],
 ["<div class=\"lastprice ${q.live?kls(q.z-q.prev):'mid'}\"><b>${px(q.z)}<\/b><span>${pct(q)}<\/span><\/div>","${mdFeed.stock(q,'lastprice')}"],
 ["<div class=\"gridQuote ${q.live?kls(q.z-q.prev):'mid'}\"><b>${px(q.z)}<\/b> ${pct(q)}<\/div>","${mdFeed.stock(q,'gridQuote')}"],
 ["<div class=\"quote\"><b>${px(q.z)}<\/b><span class=\"${q.live?kls(q.z-q.prev):'mid'}\">${pct(q)}<\/span><\/div>","${mdFeed.stock(q,'quote')}"],
 ["amt:q=>q.live?q.amtNow:null,age:q=>","amt:q=>mdFeed.show(q.k)?mdFeed.show(q.k).amt:q.live?q.amtNow:null,age:q=>"],
 ["pct:q=>q.live?diffP(q.z,q.prev):null,fall:q=>q.live?-diffP(q.z,q.prev):null","pct:q=>mdFeed.show(q.k)?mdFeed.show(q.k).r:q.live?diffP(q.z,q.prev):null,fall:q=>metric.pct(q)==null?null:-metric.pct(q)"],
 ["if(view!==1){RD.pause();$('asof').textContent=day.replaceAll('-','.')+' 收盘';","if(view!==1){RD.pause();$('asof').textContent=mdFeed.caption();"],
 ["const daily=i=>S[i].live&&S[i].ref>0?","const daily=i=>mdFeed.show(S[i].k)?mdFeed.show(S[i].k).r:S[i].live&&S[i].ref>0?"],
 ["${q.live?(finite(daily(id))?tone(daily(id))+'%':''):'停牌'}","${mdFeed.data||q.live?(finite(daily(id))?tone(daily(id))+'%':mdFeed.show(q.k)?.note||''):'停牌'}"],
 ["returns[id]=[prev,today]","returns[id]=mdFeed.data?[today,mdFeed.show(q.k)?.r]:[prev,today]"],
 ["stash=RD.watchData();current=null;","stash=RD.watchData();current=null;places.clear();returns.length=0;"],
 ["const a=stash.rows[g.j]","const a=mdFeed.data?mdFeed.project(stash.rows[g.j]):stash.rows[g.j]"],
 ["const st=()=>state[state.kind],cycle=()=>state.pane==='cycle',now=()=>idx===lastI,ds=()=>days[idx].d","const st=()=>state[state.kind],cycle=()=>state.pane==='cycle',now=()=>idx===lastI,ds=()=>days[idx].d\n const intr=()=>now()&&mdFeed.data&&!clock&&deskMode!=='legacy'?mdFeed.data:null\n const livePane=()=>!!intr()&&['pulse','market','flow','team'].includes(state.pane)\n const quoteRow=x=>mdFeed.project(x,members(x))\n function intraday(data,a){setup();return mdFeed.calculate(data,a,groups,days[lastI])}\n let feedStarted=false\n function refreshIntra(){\n  if(!now()||clock)return\n  if(intr()&&!feedStarted){\n   feedStarted=true\n   if(!state.search&&state.order==='first'&&!state.ranks&&state.from==null&&!state.hold5){state.track=false;state.order='r';state.sign=-1}\n  }\n  paint(true)\n }"],
 ["return {macroRows,macroName:","return {intraday,refreshIntra,macroRows,macroName:"],
 ["rows=memo.filter(x=>x.k===state.kind).map(withWindow).map(watchCounts5)","rows=memo.filter(x=>x.k===state.kind).map(withWindow).map(watchCounts5)\n  if(livePane())rows=rows.map(quoteRow)"],
 ["function moveTo(i,keep=false){","function moveTo(i,keep=false){\n  mdFeed.suspend()"],
 ["if(!location.hash.startsWith('#md?'))return","if(!location.hash.startsWith('#md?'))return\n  mdFeed.suspend()"],
 ["case 'latest':moveTo(lastI);break","case 'latest':moveTo(lastI);mdFeed.choose('');break"],
 ["if(t.id==='rDate')handle('date',t.value)","if(t.id==='mdSlot'){pause();mdFeed.choose(t.value);return}\n  if(t.id==='rDate')handle('date',t.value)"],
 ["${bt('move',-1,I('left'),false,ti('上一交易日')","${now()?mdFeed.menu():''}${bt('move',-1,I('left'),false,ti('上一交易日')"],
 ["<select id=\"rDate\" aria-label=\"收盘交易日\">","<select id=\"rDate\" aria-label=\"收盘交易日\" title=\"回看正式收盘\">"],
 ["days.map((p,i)=>[i,p.d]).slice(start).reverse(),idx","days.map((p,i)=>[i,p.d+(intr()&&i===idx?' 收盘':'')]).slice(start).reverse(),idx"],
 ["<span class=\"rtime ${hist0?'warn':''}\">${hist0?'历史估算':'收盘快照'} · 北京时间 15:00<\/span>\n   <span class=\"mut rcounts\">可比 ${r.n.toLocaleString()}　无成交 ${db.count-r.valid}　缺前收 ${r.valid-r.n}<\/span>\n   ","${intr()?'<span id=\"mdTime\" class=\"rtime\" title=\"'+esc(mdFeed.detail())+'\">'+mdFeed.stamp().begin.slice(11,19)+'–'+mdFeed.stamp().end.slice(11,19)+' 北京时间 '+esc(mdFeed.warning)+'<\/span><span class=\"mut rcounts\" title=\"'+esc(mdFeed.detail())+'\">有效 '+intr().market.n.toLocaleString()+'　未见成交 '+(mdFeed.stamp().counts.no_trade_observed||0)+'　缺失 '+(mdFeed.stamp().expected-mdFeed.stamp().received)+'<\/span>':\n'<span class=\"rtime '+(hist0?'warn':'')+'\">'+(hist0?'历史估算':'收盘快照')+' · 北京时间 15:00<\/span><span class=\"mut rcounts\">可比 '+r.n.toLocaleString()+'　无成交 '+(db.count-r.valid)+'　缺前收 '+(r.valid-r.n)+'<\/span>'+(now()?'<span id=\"mdTime\">'+esc(mdFeed.warning)+'<\/span>':'')}\n   "],
 ["  return `<div class=\"rmetrics\">","  if(intr()){\n   const a=intr().market,l=intr().lists\n   return '<div class=\"rmetrics\" title=\"'+esc(mdFeed.detail())+'\">'+\n    m('上涨　/　下跌','','<span class=\"rpos\">'+a.red+'<\/span> <em>/<\/em> <span class=\"rneg\">'+a.green+'<\/span>','平盘 '+(a.n-a.red-a.green))+\n    m('等权涨跌','',pc0(a.mean),'中位 '+pc0(a.mid))+\n    m('成交额 / 亿','',num(a.amt,1),'盘中累计')+\n    m('涨停 · 估','',a.up,'昨收 '+d.up,'up','rpos')+m('跌停 · 估','',a.dn,'昨收 '+d.dn,'dn','rneg')+\n    m('连板 · 估','',a.many,a.high?'最高 '+a.high+' 板':'','many')+m('炸板率 · 估','',pctv(a.br),a.broken+' 只炸板','broken')+\n    m('昨板溢价','',pc0(a.prem),'可比 '+l.prem.length,'prem')+m('昨板晋级 · 估','',pctv(a.grad),l.grad.length+' / '+l.prem.length,'grad')+'<\/div>'\n  }\n  return `<div class=\"rmetrics\">"],
 ["let a=hist(20,i=>i).filter(i=>i>=start),d=days[idx]","let a=hist(20,i=>i).filter(i=>i>=start),d=intr()?.market||days[idx]"],
 ["60 日新高 / 低　${clrCount(d.newtop,d.newlow)}","${intr()?\"\":\"60 日新高 / 低　\"+clrCount(d.newtop,d.newlow)}"],
 ["${a.length} 日<\/small><\/div><div class=\"r3wide\">","${a.length} 日${intr()?\"收盘\":\"\"}<\/small><\/div><div class=\"r3wide\">"],
 ["let keys=['rank5','name','days5',...(cycle()?hist(matrixCols5(),i=>'col'+(idx-i)):paneCols[state.pane])]","let keys=['rank5','name','days5',...(cycle()?hist(matrixCols5(),i=>'col'+(idx-i)):paneCols[state.pane])]\n  if(livePane()&&state.pane==='pulse')keys=['rank5','name','days5','ret','x','ds','money','pos','dp']\n  if(livePane()&&state.pane==='flow')keys=['rank5','name','days5','ret','money','share','ds','x5','x20']"],
 ["[key,...metrics[key]])","[key,...(livePane()&&({n:['有效'],ret:['涨跌%','盘中有效报价等权涨幅'],money:['额/亿','行情源盘中累计成交额'],share:['份额%','盘中累计成交份额'],up:['涨停估'],dn:['跌停估'],ht:['连板估'],ds:['份额差','盘中成交份额减上一收盘估计份额'],dp:['上涨差','盘中上涨占比减上一收盘上涨占比'],rank5:['热度','最近 5 个收盘交易日的排名']})[key]||metrics[key])])"],
 ["...(paneCols[state.pane]||[])","...(paneCols[state.pane]||[]),...(intr()&&state.pane==='pulse'?['money']:intr()&&state.pane==='flow'?['ret']:[])"],
 ["...(paneCols[v]||[])","...(paneCols[v]||[]),...(intr()&&v==='pulse'?['money']:intr()&&v==='flow'?['ret']:[])"],
 ["k==='plus'?'成交份额高于前3日均值'","k==='plus'?(livePane()?'成交份额高于上一收盘估算':'成交份额高于前3日均值')"],
 ["${cycle()?'点日期列排序 · 点格回放':","${livePane()?'热度、近5日按收盘　·　差值对比上次收盘':cycle()?'点日期列排序 · 点格回放':"],
 ["function groupHeader(x){\n  const g=groups[x.j]","function groupHeader(x){\n  const g=groups[x.j];if(intr())x=quoteRow(x)"],
 ["份额 <b>${x.amt==null?'':num(x.amt)+'×'}<\/b><\/span><span>涨跌停","份额 <b>${intr()?pctv(x.share,2):x.amt==null?'':num(x.amt)+'×'}<\/b><\/span><span>涨跌停${intr()?'估':''}"],
 ["panelChart(x)+relative(x)","panelChart(x)+relative(intr()?quoteRow(x):x)"],
 ["let core=part(0),lead=part(1),hot=part(2)","let core=part(0),lead=part(1),hot=intr()?intr().groups[x.j].hot:part(2)"],
 ["rest:x.ok?ids.filter(i=>!hot.includes(i)):[]","rest:x.ok?(intr()?intr().groups[x.j].tail:ids.filter(i=>!hot.includes(i))):[]"],
 ["function eventList(){\n  let kind=state.bucket","function eventList(){\n  let kind=state.bucket\n  if(intr()&&Object.hasOwn(intr().lists,kind))return intr().lists[kind].map(v=>({...v,flags:v.height?v.height+' 板':bkeys[kind]}))"],
 ["let a=event?eventList():ls[state.role].map(i=>stockRow(i,ls))","let a=event?eventList():ls[state.role].map(i=>stockRow(i,ls))\n  const realtime=intr()&&(!event||Object.hasOwn(intr().lists,state.bucket))\n  if(realtime&&!event)a=a.map(t=>{\n    const v=intr().values[t.id],flags=v.note||['major','core','lead','hot'].filter(k=>ls[k].includes(t.id)).map(k=>({major:'中军',core:'容量',lead:'前排',hot:'前三'})[k]).join(' ')\n    return {...t,...v,flags}\n  })"],
 ["let row={...t,...data.rows.get(t.id)}","let row={...t,...data.rows.get(t.id)};if(realtime)row.r=t.r"],
 ["['r','当日%','选中日期涨跌幅']","['r',realtime?'盘中%':'当日%','选中日期涨跌幅']"],
 ["['close','收盘'],['r','涨跌%'],['er','超额'],['amt',now()?","['close',realtime?'现价':'收盘'],['r','涨跌%'],['er','超额'],['amt',now()?"],
 ["bt('tabList','0','当日',!tracking)","bt('tabList','0',realtime?'盘中':'当日',!tracking)"],
 ["let txt=(now()?'进入日 K 工作区 '","let txt=(realtime&&p.raw?.source_time?p.raw.source_time.slice(11,19)+'　':'')+(now()?'进入日 K 工作区 '"],
 ["${bt('span',-1,'区间',state.period===-1)}","${intr()?'<small class=mdClose>'+ds().slice(5)+' 收盘<\/small>':''}${bt('span',-1,'区间',state.period===-1)}"],
 ["x.five[3]!=null&&x.five[3]<=0","(livePane()?x.five[4]:x.five[3])!=null&&(livePane()?x.five[4]:x.five[3])<=0"],
 ["x.five[3]!=null&&x.five[3]>=0","(livePane()?x.five[4]:x.five[3])!=null&&(livePane()?x.five[4]:x.five[3])>=0"],
 ["drop:q=>q.back==null?null:-q.back","drop:q=>mdFeed.drawdown(q)"],
 ["g.days>1?r.window(g.days):[r.t]","g.days>1?r.window(g.days):[mdFeed.point(q,r)]"],
 ["matrixDays===1?[r.t]:r.window(matrixDays)","matrixDays===1?[mdFeed.point(q,r)]:r.window(matrixDays)"],
 ["if(!effective.length)hit=q.refs.map(r=>({r,t:r.t,points:r.t.tags,groups:[]}))","if(!effective.length)hit=q.refs.map(r=>mdFeed.hit(q,r))"],
 ["let list=pointScope==='hits'?hitList(q):q.refs.map(r=>({r,t:r.t,points:r.t.tags,groups:[]}))","let list=pointScope==='hits'?hitList(q):q.refs.map(r=>mdFeed.hit(q,r))"],
 ["q.dist=choice?Math.min(...hits.map(h=>h.t.dist)):null;","q.dist=hits.reduce((d,h)=>h.t.dist==null?d:Math.min(h.t.dist,d??Infinity),null);"],
 ["if(!h){let t=r.days.find(t=>t.n===n)||r.t;h={r,t,points:t.tags,groups:[]}}","if(!h){let t=r.days.find(t=>t.n===n)||r.t;if(n==null||pointScope==='all'||!rulesFor(F()).length)t=mdFeed.point(q,r,t);h={r,t,points:t.tags,groups:[]}}"],
 ["${t.gap===0?'收在该位':(t.gap>0?'高于':'低于')+' '+Math.abs(t.gap).toFixed(2)+'%'}","${mdFeed.signed(t)}"],
 ["价位 / 距离<\/span><span>对应动作<\/span>","价位 / 距离<\/span><span>${mdFeed.data?'收盘动作':'对应动作'}<\/span>"],
 ["<small>${pc(t.gap)}<\/small>","<small>${t.spot?'盘中 ':''}${pc(t.gap)}<\/small>"],
 ["点行切换日 K 对照线。同价的不同位置逐条列出。","${mdFeed.data?'盘中距离按行情前收折算到日 K 基准。接近看现价，其他动作看已收盘日 K。':'点行切换日 K 对照线。同价的不同位置逐条列出。'}"],
 ["距离按命中当天的收盘价计算，","${mdFeed.data&&g.days===1?'距离和接近看盘中，动作与根数看收盘。':'距离按命中当天的收盘价计算，'}"],
 ["收盘相对该位的绝对距离不超过 1%。自定义距离可只填下方范围。","单日按所选行情，历史多日按对应收盘。距该位不超过 1%。"],
 ["let best=null,diff=Infinity\n  if(q.live)for(let c of bands){\n   let [l,h]=c.b,z=q.z,t=","let best=null,diff=Infinity,z=intr()?mdFeed.mark(q):q.live?q.z:null\n  if(z!=null)for(let c of bands){\n   let [l,h]=c.b,t="],
 ["let b=best?.b,pos=b?(q.z-b[0])","let b=best?.b,pos=b?(z-b[0])"],
 ["['pos','带内位置']","['pos',intr()?'盘中位置':'带内位置']"],
 ["['成交额',q.live?q.amtNow.toFixed(2):'—',q.live?'亿':'']","[mdFeed.data?'盘中成交额':'成交额',mdFeed.data?mdFeed.show(q.k)?.amt?.toFixed(2):q.live?q.amtNow.toFixed(2):'—',mdFeed.data?mdFeed.show(q.k)?.amt!=null?'亿':'':q.live?'亿':'']"],
 ["function render(keep=true,scroll=false){","function refreshQuoteView(){\n const q=current,h=q?.inspect&&q.shown,opened=$('modal').open&&activeModal\n render(true)\n if(q&&q===current&&h&&h.r&&$('plot')&&h.t.n===q.i){\n  focusHit(q,hitList(q).find(m=>m.r===h.r&&m.t.n===h.t.n)||mdFeed.hit(q,h.r))\n  ribbon(q);cardFoot(q);draw()\n }\n if(opened==='points'||opened==='why'){\n  if(!current||current!==q)closePop()\n  else if(opened==='points')pointDialog(q)\n  else why(q)\n }\n if(opened==='matrix')$('modalBody').innerHTML=matrixHTML()\n}\nfunction render(keep=true,scroll=false){"],
 ["let d=q.a.slice(-30),max=Math.max(...d.map(r=>r[3])),min=Math.min(...d.map(r=>r[4]))", "let t=mdFeed.provisional(q),d=t?q._last.slice(-29).concat([t.row]):q._last.slice(-30),max=Math.max(...d.map(r=>r[3])),min=Math.min(...d.map(r=>r[4]))"],
 ["let slice=a.slice(start,end+1),ma=Math.max(...slice.map(r=>r[3])),mi=Math.min(...slice.map(r=>r[4])),vol=Math.max(1,...slice.map(r=>r[5]))", "const t=!replay&&end===q.i&&a[end]?mdFeed.provisional(q):null\n if(!replay){if(t)plot.dataset.mdProvisional=t.date;else delete plot.dataset.mdProvisional}\n if(!mini&&!replay&&!t){const el=$('ohlc');if(el)el.removeAttribute('title')}\n let slice=a.slice(start,end+1);if(t)slice.push(t.row)\n let ma=Math.max(...slice.map(r=>r[3])),mi=Math.min(...slice.map(r=>r[4])),vol=Math.max(1,...slice.map(r=>r[5]))"],
 ["let slots=end-start+1+(mini?0:blankSlots),dx=", "let slots=end-start+1+(mini?(t?1:0):Math.max(blankSlots,t?1:0)),dx="],
 ["ln(x,T,x,vb,grid,.85);ink(mini?dates(q,i).slice(5):dates(q,i),j===xt&&!(!mini&&blankSlots)?R:x,H-10,muted,mini?11:12,j===xt&&!(!mini&&blankSlots)?'right':j===0?'left':'center')", "ln(x,T,x,vb,grid,.85);if(!t||j!==xt)ink(mini?dates(q,i).slice(5):dates(q,i),j===xt&&!(!mini&&blankSlots)?R:x,H-10,muted,mini?11:12,j===xt&&!(!mini&&blankSlots)?'right':j===0?'left':'center')"],
 ["ln(L,V,R,V,grid);ln(L,vb,R,vb,grid)", "if(t)ink(t.date.slice(5)+' 盘中',R,H-10,muted,12,'right');ln(L,V,R,V,grid);ln(L,vb,R,vb,grid)"],
 ["for(let j=start;j<=end;j++)candle(a[j],X(j),Y,dx)", "for(let j=start;j<=end;j++)candle(a[j],X(j),Y,dx)\n if(t){g.save();g.globalAlpha=.72;candle(t.row,X(end+1),Y,dx);g.restore()}"],
 ["let match=mini?q.main:q.shown,idx=match?.t.n", "if(t){let r=t.row,x=X(end+1),v=Yv(r[5]),col=r[2]>=r[1]?red:green,w=Math.max(.8,Math.min(dx*.7,27));g.save();g.globalAlpha=.72;rect(x-w*.5,v,w,vb-v,col+'a8');g.restore()}\n let match=mini?q.main:q.shown,idx=match?.t.n"],
 ["let c=a[end][2]\n if(!tagList.length||tagList[0].price!==c)tag(c,c>=(a[end-1]?.[2]||0)?red:green)", "let c=t?t.row[2]:a[end][2]\n if(!tagList.length||tagList[0].price!==c)tag(c,c>=(t?a[end][2]:(a[end-1]?.[2]||0))?red:green)"],
 ["let {x,y}=pointer,i=nearest(x),blank=!mini&&blankSlots>0&&x>X(end)+dx/2,xx=blank?x:X(i);", "let {x,y}=pointer,i=nearest(x),atTemp=!!t&&x>X(end)+dx/2&&x<=X(end+1)+dx/2,blank=!atTemp&&!mini&&Math.max(blankSlots,t?1:0)>0&&x>X(end)+dx/2,xx=atTemp?X(end+1):blank?x:X(i);"],
 ["ink(dates(q,i),tx+41,H-10,tagInk(canvasThemeColor('#9baec7','bg')),12,'center')", "ink(atTemp?t.date:dates(q,i),tx+41,H-10,tagInk(canvasThemeColor('#9baec7','bg')),12,'center')"],
 ["readout(q,i,replay?'rQuote':'ohlc',optsChart.avg)", "if(atTemp)mdFeed.readK(t);else readout(q,i,replay?'rQuote':'ohlc',optsChart.avg)"],
 ["}else readout(q,end,replay?'rQuote':'ohlc',optsChart.avg)", "}else if(t)mdFeed.readK(t);else readout(q,end,replay?'rQuote':'ohlc',optsChart.avg)"],
 ["function cardQuote(row,n){\n let q=row.q,r=q.a[n]","function cardQuote(row,n,live=false){\n let q=row.q,t=live?mdFeed.provisional(q):null,r=q.a[n]\n if(t){const [_,o,c,h,l]=t.row\n  row.quote.innerHTML='<b>盘中</b><span>开 '+px(o)+'</span><span>高 '+px(h)+'</span><span>低 '+px(l)+'</span><span>现 <b class=\"'+kls(t.pct)+'\">'+px(c)+'</b></span>';return}"],
 ["let n=date==null?q.i:row.byDate.get(date)","if(date===-1){\n   const t=mdFeed.provisional(q);guide.hidden=!t\n   if(t){cardQuote(row,q.i,true);guide.style.left=fr.X(q.i+1)+'px';guide.firstElementChild.style.top=(fr.Y(t.row[2])-fr.T)+'px'}\n   else row.quote.textContent='无日 K'\n   continue\n  }\n  let n=date==null?q.i:row.byDate.get(date)"],
 ["cardQuote(row,n);guide.hidden=date==null","cardQuote(row,n,date==null);guide.hidden=date==null"],
 ["cardQuote(row,q.i)\n  canvas.onpointermove","cardQuote(row,q.i,true)\n  canvas.onpointermove"],
 ["syncCards(x>=fr.L&&x<=fr.R?q.a[fr.nearest(x)][0]:null)","syncCards(x>=fr.L&&x<=fr.R?(mdFeed.provisional(q)&&x>fr.X(q.i)+fr.dx/2?-1:q.a[fr.nearest(x)][0]):null)"]
];

// First main band recovery. Input is a sealed R6 close. Never consume the intraday row.
// Keep the original structure authoritative, including unbroken and expired bands.
function needsFirst(q){
 return q.live && q.why && !q.b?.length && !q.w?.length && q.nbar>=16 &&
   ((q.o!=null&&q.why==='首带待确认')||(q.o==null&&q.why==='未见独立下跌'&&q.nbar>=39));
}
function bandAssert(x){if(!x)throw Error('invalid close for first band')}
function readBars(raw,q,D){
 const buf=Buffer.from(raw,'base64'),a=[];
 let pos=0,d=0,c=0;
 function val(){
  let n=0,f=1;
  for(let j=0;j<8&&pos<buf.length;j++){
   const b=buf[pos++];n+=(b&127)*f;f*=128;
   if(!(b&128)){bandAssert(Number.isSafeInteger(n));return n%2?-(n+1)/2:n/2}
  }
  throw Error('bad close stream')
 }
 while(pos<buf.length){
  const prev=d;d+=val()+1;const o=c+val();c=o+val();
  const h=Math.max(o,c)+val(),l=Math.min(o,c)-val(),v=val();
  bandAssert((!a.length||d>prev)&&D[d]&&l>0&&l<=Math.min(o,c)&&h>=Math.max(o,c)&&v>=0);
  a.push([d,o,c,h,l,v]);
 }
 bandAssert(a.length===q.nbar&&c===q.z&&D[d]===q.last&&q.last===D.at(-1));
 return a
}
function firstStructure(a,origin){
 const c=a.map(r=>r[2]),h=a.map(r=>r[3]),l=a.map(r=>r[4]),n=c.length-1;
 const tr=a.map((r,j)=>{let p=j?c[j-1]:r[1];return (Math.max(r[3],p)-Math.min(r[4],p))/p});
 const v=[.02],eps=1e-9;
 function vol(i){
  if(v[i]!=null)return v[i];
  const x=tr.slice(Math.max(0,i-20),i).sort((x,y)=>x-y);
  return v[i]=Math.max(.002,(x[(x.length-1)>>1]+x[x.length>>1])/2)
 }
 function extreme(values,i,end,high=false){
  let p=i;for(;i<=end;i++)if(high?values[i]>values[p]:values[i]<values[p])p=i;
  return p
 }
 function expired(floor,start){
  let below=0;
  for(let t=start;t<=n;t++){below=c[t]<floor?below+1:0;if(below===21)return t}
  return null
 }
 function major(i,start){
  const p=extreme(c,start,i-1,true);let m=p,records=0,worst=0;
  for(let j=p+1;j<=i;j++){
   worst=Math.max(worst,c[j-1]-c[j]);if(c[j]<c[m]){m=j;records++}
  }
  const fall=c[p]-c[m];
  return fall>0&&records>=3&&worst/fall<=.8&&fall/(c[p]*vol(Math.max(1,p)))>=3.8
 }
 function bounce(i){
  let m=i;
  for(let j=i+1;j<=n&&l[j]>=l[i];j++){
   if(c[j]<c[m])m=j;
   if(c[j]-c[m]>=2.4*vol(m)*c[m]-eps)return j
  }
  return null
 }
 function split(i,local){
  let p=i+1,unit=vol(i)*l[i],top=-Infinity,atPeak=-Infinity;
  for(let j=i+1;j<=n&&l[j]>=l[i];j++){
   top=Math.max(top,c[j]);
   if(j===i+1||h[j]>h[p]){p=j;atPeak=top}
   if(h[p]-l[i]<1.25*unit||h[p]<=h[i]&&(local?c[p]:atPeak)<=c[i])continue;
   if(j===p){
    if(j>i+1&&h[j]-Math.max(c[j],a[j][1])>=.45*unit&&c[j]<=c[j-1])return [p,j]
   }else if(c[p]-c[j]>.12*unit||h[p]-h[j]>.25*unit||((local||p>i+1)&&c[p]<c[p-1])||j-p>=2)return [p,j]
  }
  return []
 }
 function band(i,local=false,since=0){
  const j=bounce(i);if(j==null)return null;
  const [p,t]=split(i,local);if(p==null)return null;
  const m=Math.max(j,t,since);
  return [l[i],h[p],m,p,expired(l[i],m),0,i,p]
 }
 // Thresholds and tie handling mirror structure.py, in integer thousandths.
 function decline(start,dr=3.8,up=2.4,wave=true){
  let p=start,m=p,records=0,worst=0,hit=false;
  for(let j=p+1;j<=n;j++){
   if(!hit&&c[j]>=c[p]){p=m=j;records=worst=0;continue}
   if(c[j]<c[m]){m=j;records++}
   worst=Math.max(worst,c[j-1]-c[j]);
   const fall=c[p]-c[m],valid=records>=3&&worst<=.8*fall+eps;
   if(!hit&&fall>=dr*c[p]*vol(p)-eps&&(valid||!wave))hit=true;
   if(hit&&c[j]-c[m]>=up*c[m]*vol(m)-eps)return [p,extreme(l,p+1,j),j,wave||valid]
  }
  return hit?[p,extreme(l,p+1,n),null,false]:[]
 }
 function crossing(b,primary=false){
  if(!b)return null;
  for(let j=primary?b[2]:b[3]+1;j<(b[4]??n);j++)if(Math.min(c[j],c[j+1])>b[1])return j;
  return null
 }
 let o=origin,root;
 if(o==null){
  // Ignore the first 20 IPO bars only if the original engine found no origin.
  for(let i=n-1;i>=23;i--){
   const start=Math.max(20,i-120);
   if(l[i+1]<l[i]||l[i]>=l[extreme(l,start,i-1)]||!major(i,start)||expired(l[i],i)!=null)continue;
   root=band(i);if(root){o=i;break}
  }
 }else{
  if(expired(l[o],o)!=null)return null;
  for(let t=o;t<n;){
   const [,i,j,ok]=decline(t);
   if(j==null)break;
   t=j;if(ok&&(root=band(i,false,j)))break;
  }
 }
 if(!root||root[4]!=null)return null;
 function levels(dr,up){
  const rows=[root];
  for(let t=bounce(root[6]);t<n;){
   const [high,i,j,valid]=decline(t,dr,up,false);
   if(j==null)break;
   t=j;if(!valid)continue;
   const [p,conf]=split(i,false);if(p==null)continue;
   const prev=rows.at(-1),base=prev[1],lock=Math.max(j,conf);
   if(h[p]<=base||c[extreme(c,i,p,true)]<=base||c[high]<=base)continue;
   const ref=prev[4]!=null&&prev[4]<high?prev[4]:prev[3];
   let above=false;
   for(let k=ref+2;k<=high;k++)if(Math.min(c[k-1],c[k])>base){above=true;break}
   if(!above)continue;
   if(l[i]>base)rows.push([base,l[i],lock,i,expired(base,lock),1,i,p]);
   const low=Math.max(l[i],base);rows.push([low,h[p],lock,p,expired(low,lock),0,i,p])
  }
  return rows
 }
 function next(z,b){
  let [p,i,j]=decline(Math.max(z,b[2]));
  if(i==null)return [];
  while(j!=null){
   const part=band(i,true),u=crossing(part),until=u==null?n:Math.max(u+1,part[2]);
   let t=j+1;while(t<=until&&l[t]>=l[i])t++;
   if(t>until)return [i,j,null,part];
   i=t;j=null;let m=t;
   for(let k=t;k<=n;k++){
    if(l[k]<l[i])i=k;if(c[k]<c[m])m=k;
    if(c[k]-c[m]>=2.4*c[m]*vol(m)){j=k;break}
   }
  }
  return [null,null,[p,i]]
 }
 const b=levels(3.8,2.4),f=levels(2.4,1.8),w=[];
 let i=root[6],lock=root[2],part=root,p=null;
 for(;;){
  const z=crossing(part,!w.length),[k,t,pending,local]=z==null?[]:next(z,part);
  const end=k==null?n:k-1;
  bandAssert(i<=end&&(z==null||z<=end));
  w.push([i,lock,z,end,w.at(-1)?.[5]??null,extreme(h,i,end,true),w.length?part:null]);
  if(k==null){p=pending??null;break}
  i=k;lock=t;part=local
 }
 const same=f.length===b.length&&b.every((r,i)=>[0,1,3,6,7].every(k=>r[k]===f[i][k]));
 return {o,b,f:same?[]:f,w,p}
}

const firstBand=(()=>{
function hiIx(a,s,e,g=3){let k=s;for(let i=s+1;i<=e;i++)if(a[i][g]>=a[k][g])k=i;return k}
function atr(a,i){
 let vals=[]
 for(let k=Math.max(1,i-20);k<i;k++){let b=a[k],p=a[k-1][2];vals.push((Math.max(p,b[3])-Math.min(p,b[4]))/p)}
 vals.sort((a,b)=>a-b);let n=vals.length;return Math.max(.002,n?(vals[(n-1)>>1]+vals[n>>1])/2:.02)
}
function evts(a,b,n=a.length-1,retro=false){
 let E=[],end=Math.min(b[4]??n,n),m=retro?b[3]+1:b[2]
 for(let s of [1,-1]){
  let edge=b[s>0?1:0],i=m
  while(i<=end){
   if((a[i][2]-edge)*s<=0){i++;continue}
   let j=i+1,lo=a[i][2],low=i,turns=0,ok=null,tr=s<0?atr(a,i)*edge:0
   while(j<=end&&(a[j][2]-edge)*s>0){
    if(a[j][4]<a[low][4])low=j
    if(a[j][2]<lo){turns++;lo=a[j][2]}
    if(ok==null&&(s>0||(edge-lo>=1.5*tr&&a[i][2]-lo>=.6*tr&&(turns>=2||a[i][2]-lo>=tr))))ok=j
    j++
   }
   E.push({s,i,ok,low,edge,back:j<=end?j:null,bars:j-i,kind:ok!=null?(s>0?'U':'D'):j<=end?(s>0?'u':'d'):'P'});i=j+1
  }
 }
 return E.sort((x,y)=>x.i-y.i)
}
function bandChoice(q,a){
 let n=a.length-1,c=a[n][2],f=0,best=1e9
 for(let j=0;j<q.b.length;j++){
  let b=q.b[j], [l,u,m]=b
  if(b[4]!=null||m>n)continue
  let d=Math.max(l-c,0,c-u)/c
  let prior=!!evts(a,b).find(e=>e.kind==='U')
  // avoid choosing a new incidental layer over an established support at the same price
  let near=d+(prior?0:.023)+(b[5]?.011:0)+(u-l<c*.018?.015:0)
  if(near<best){best=near;f=j}
 }
 return f
}
function run(a,b,n=a.length-1){
 let [l,u,m]=b,e=Math.min(b[4]??n,n),top=0,suffix=0
 for(let i=m;i<=e;i++)if(5*(a[i][2]-l)>=4*(u-l)){top++;suffix++}else suffix=0
 return {l,u,m,e,top,suffix,peak:hiIx(a,Math.max(m,e-29),e,2),downs:evts(a,b).filter(f=>f.s===-1)}
}
const diffP=(v,u)=>u&&v!=null?100*(v-u)/u:null
function heights(q,a,g,r){
 const [i,lock,z,e,ph,h,b]=g,edge=(r===0?q.b[0]:b)?.[1]
 let stats={edge,now:diffP(a[e][2],a[i][4]),max:diffP(a[h][3],a[i][4]),peak:null,run:null,two:null}
 if(z==null||!edge)return stats
 let pk=z,stop=null,tracked=null,lo=null
 for(let j=z+1;j<=e;j++){
  if(a[j][3]>a[pk][3])pk=j
  if(tracked!=null&&a[j][2]<a[tracked][2]){stop=j;break}
  if(a[j][2]<a[j-1][2])lo=j
  else if(a[j][2]>a[j-1][2]&&lo!=null){tracked=lo;lo=null}
 }
 let mx=hiIx(a,z,e),two=a[z][2]>=a[z+1][2]?z:z+1
 return {...stats,pk,stop,mx,tp:two,run:diffP(a[pk][3],edge),peak:diffP(a[mx][3],edge),two:diffP(a[two][2],edge)}
}

// Rebuild the same sparse R6 summaries as the main close pipeline.
// Only dependent fields are returned. No names, OHLC history, raw feed or preferences.
function firstPatch(q,D,raw){
 if(!needsFirst(q))return null;
 const a=readBars(raw,q,D),n=a.length-1,x=firstStructure(a,q.o);
 if(!x)return null;
 const {o,b,w,f}=x,age=n-o+1,od=D[a[o][0]];
 const [yr,mo,da]=D.at(-1).split('-').map(Number);
 const cutoff=new Date(Date.UTC(yr-1,mo-1,Math.min(da,new Date(Date.UTC(yr-1,mo,0)).getUTCDate()))).toISOString().slice(0,10);
 const why=age<16?'起点不足 16 根':od<cutoff?'起点超过一年':w[0][2]==null?'首次突破待确认':'';
 const fi=bandChoice(x,a),top=run(a,b[fi]);
 const v={age,w:w.length,days:n-w.at(-1)[0]+1,fi,str:top.top,streak:top.suffix};
 const data=w.map((u,j)=>heights(x,a,u,j));
 const z=q.z,dirs=[];
 for(const band of b){
  if(band[4]!=null||band[2]>=n)continue;
  const [l,h,m]=band,box=h-l,week=a.slice(Math.max(m,n-9));
  if(week.filter(t=>t[2]>=h-.2*box&&t[2]<=h+.2*box).length>=3&&z>=h-.45*box&&z<=h+.5*box)dirs.push(0);
  if(week.some(t=>t[4]<=l+.15*box)&&z<=l+.65*box&&z>=l*.86)dirs.push(1);
  if(evts(a,band).some(e=>e.kind==='U'&&e.ok<n)&&(z<=h*1.06&&z>=h*.94||a[n][4]<=h&&a[n][3]>=h)&&a[hiIx(a,Math.max(m,n-20),n-1,2)][2]>z)dirs.push(2);
 }
 const stair=q.st.at(-1)?.[0];
 if(stair?.length>=2&&n-stair.at(-1)[2]<=60)dirs.push(3);
 const points=new Map(),anchors=[];
 function add(p){
  if(p[4]==null||p[4]<1||p[4]>n||p[1]<0||p[1]>n||p[0]<=0)return;
  const id=p.slice(0,4).join('_');if(!points.has(id))points.set(id,p)
 }
 function edges(row,j,dn,up){
  for(let s=0;s<2;s++)add([row[s],row[2],s?up:dn,j,row[2]])
 }
 b.forEach((t,j)=>edges(t,j+1,'l','u'));
 f.forEach((t,j)=>edges(t,j+1,'g','f'));
 function price(y){anchors.push(y);return y}
 w.forEach(([i,m,,,ph,,local],j)=>{
  add([price(a[i][4]),i,'o',j+1,m]);
  if(ph!=null)add([price(a[ph][3]),ph,'p',j,m]);
  if(local)edges(local,j+1,'b','v')
 });
 for(const p of q.pts)if(p[1]>=o)add(p);
 q.alt.forEach((i,j)=>add([price(a[i][4]),i,'a',j+1,Math.max(i+1,o)]));
 const used=new Set();
 for(const [legs] of q.st.slice().reverse())legs.forEach(([h,l,m],j)=>{
  const key=h+'_'+l;if(used.has(key))return;used.add(key);
  add([price(a[h][2]),h,'s',j+1,m]);add([price(a[l][2]),l,'r',j+1,m])
 });
 const bytes=[1];
 for(const p of points.values()){
  const [u,i,type,num,start]=p,ago=Math.max(start,n-20),events=[];
  // A recovered B1 can be above its edge on the first day that edge is known.
  const primary=type==='u'&&num===1;
  function note(j,event){if(j>=ago)events.push(6*(j-ago)+event)}
  for(const {s,i,ok,back} of evts(a,[u,u,start,0,null])){
   if(i===start&&(a[i-1][2]-u)*s>0&&!(primary&&s>0))continue;
   if(ok!=null)note(ok,s>0?0:2);
   else if(back!=null)note(back,s>0?1:3);
   if(s>0)note(i,4);
   else for(let t=Math.max(ago,i);t<(ok??back??n+1);t++)note(t,5)
  }
  let above=0,below=0,ever=false;
  for(let t=start;t<ago;t++)if(a[t][2]>=u){above++;below=0;ever=true}else{below++;above=0}
  let value=above?2*above:ever?2*below-1:0;
  while(value>127){bytes.push((value&127)|128);value>>>=7}
  bandAssert(events.length<=255);bytes.push(value,events.length,...events)
 }
 return {...x,od,v,data,why,back:diffP(z,a[w.at(-1)[5]][3]),dirs:[...new Set(dirs)],anchors,events:Buffer.from(bytes).toString('base64')}
}

return {patch:firstPatch}
})();

// Read-through cache for existing on-demand releases. Keys are derived only from the
// publisher's immutable close, independent of reader, intraday, macro and preferences.
// A private build can inline exactly the same {version,src,rows} under scan.firstBand.
const firstJobs=new Map();
function firstId(m){
 const names=Object.keys(m).filter(k=>/^(?:snap|k|scan)-\d+\.bin$/.test(k)).sort();
 return sha(JSON.stringify(['first/1',m[MACRO]?.access?.meta?.r5||m['index.html'].sha,...names.map(k=>[k,m[k].size,m[k].sha])]))
}
async function firstBuild(s,rel,m){
 async function file(k){
  const item=m[k];
  bandAssert(item&&fileOK(k)&&item.size<=2300000);
  const bytes=Buffer.from(await readAsset(s,rel,k,item,'arrayBuffer'));
  bandAssert(bytes.length===item.size&&sha(bytes)===item.sha);
  return bytes
 }
 const html=(await file('index.html')).toString('utf8');
 const match=/^ const cfg=(\{.*\}),included=window\.MD_EMBEDDED,/m.exec(html);
 bandAssert(match);
 const cfg=JSON.parse(match[1]);
 bandAssert(cfg.schema===1&&digestOK(cfg.src)&&cfg.date.replaceAll('-','')===rel.slice(1,9)&&
    (!m[MACRO]?.access?.meta?.r5||m[MACRO].access.meta.r5===cfg.src)&&
    cfg.count>0&&cfg.count<=10000&&cfg.shardOf.length===cfg.count&&cfg.shards.length<=150);
 async function bundle(names,re,limit){
  bandAssert(names.length>0&&names.length<=8);
  const parts=await Promise.all(names.map(k=>{
   bandAssert(re.test(k)&&m[k]?.sha===cfg.files[k].sha);
   return file(k)
  }));
  return unpackSnap(Buffer.concat(parts),limit)
 }
 const [{D,S},delta]=await Promise.all([bundle(cfg.snap,/^snap-\d\d\.bin$/,32000000),
   cfg.kDelta?bundle(cfg.kDelta,/^k-\d{3}\.bin$/,32000000):null]);
 bandAssert(S.length===cfg.count&&D.at(-1)===cfg.date&&(!delta||delta.schema===1&&delta.source===cfg.src&&delta.rows));
 const blocks=new Map(),rows={};
 let needed=0;
 S.forEach((q,i)=>{
  if(!needsFirst(q))return;
  bandAssert(/^(sh6|sz0|sz3)\d{5}$/.test(q.k));
  const k=cfg.shards[cfg.shardOf[i]];
  if(!blocks.has(k))blocks.set(k,[]);
  blocks.get(k).push(q);needed++
 });
 const queue=Array.from(blocks);
 // Limit peak heap and reads. Only decompress shards with missing B1s, once per close.
 async function worker(){
  while(queue.length){
   const [k,stocks]=queue.pop();
   const raw=await bundle([k],/^k-\d{3}\.bin$/,12000000);
   for(const q of stocks){
    let bytes=raw[q.k]??'';
    const x=delta?.rows[q.k];
    if(x!==undefined){
     bandAssert(Array.isArray(x)&&x.length===2&&Number.isInteger(x[0])&&x[0]>=0&&x[0]<=bytes.length&&typeof x[1]==='string');
     bytes=bytes.slice(0,x[0])+x[1]
    }
    const v=firstBand.patch(q,D,bytes);
    if(v)rows[q.k]=v;
   }
  }
 }
 await Promise.all(Array.from({length:Math.min(8,queue.length)},()=>worker()));
 const result={version:1,src:cfg.src,rows:Object.fromEntries(Object.entries(rows).sort(([a],[b])=>a.localeCompare(b)))};
 bandAssert(Object.keys(rows).length<=needed);
 return gzipSync(JSON.stringify(result),{level:5})
}
async function firstLoad(s,rel,m,id){
 // Bounded ring, no new daily retention or changes to daily-v1, manifests or current.
 const day=Date.UTC(+rel.slice(1,5),+rel.slice(5,7)-1,+rel.slice(7,9))/86400000;
 const slot='first-band-v1/'+(day%4),saved=await get(s,slot);
 if(saved?.id===id&&typeof saved.body==='string'){
  const b=Buffer.from(saved.body,'base64');
  if(b.length>0&&sha(b)===saved.digest)return {b,cache:'hit'}
 }
 const active=async()=>{
  const now=(await get(s,'current'))?.release;
  if(now===rel)return true;
  const manifest=relOK(now)&&await loadManifest(s,now);
  return manifest&&fastCompatible(manifest)&&firstId(manifest)===id
 };
 if(!await active())return null;
 const b=await firstBuild(s,rel,m);
 bandAssert(b.length<1000000);
 if(await active()){
  const row={id,digest:sha(b),body:b.toString('base64')};
  await s.setJSON(slot,row);
  const check=await get(s,slot);
  bandAssert(check?.id===id&&check.digest===row.digest&&check.body===row.body)
 }
 return {b,cache:'built'}
}
async function firstResponse(s,rel){
 const m=await loadManifest(s,rel);
 if(!fastCompatible(m))return resp({ok:false},404);
 const id=firstId(m);
 if(!firstJobs.has(id))firstJobs.set(id,firstLoad(s,rel,m,id).finally(()=>firstJobs.delete(id)));
 const result=await firstJobs.get(id);
 if(!result)return resp({ok:false},409);
 const {b,cache}=result;
 return resp(b,200,'application/octet-stream',{'Content-Length':String(b.length),'X-Content-SHA256':sha(b),'X-Band-Cache':cache})
}

// Install after the authenticated template has been checked and only on scan.
const firstEdits=[
 ["function scan(){\n   if(all)return null",String.raw`async function loadFirst(){
   const c=new AbortController(),timer=setTimeout(()=>c.abort(),20000)
   try{
    const res=await fetch('/api/md/first-band/'+window.MD_RELEASE,{credentials:'same-origin',cache:'no-store',signal:c.signal})
    required(res.ok)
    const raw=await res.arrayBuffer()
    required(raw.byteLength<=1000000&&Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',raw)),b=>b.toString(16).padStart(2,'0')).join('')===res.headers.get('X-Content-SHA256'))
    return await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'))).json()
   }finally{clearTimeout(timer)}
 }
 function scan(){
   if(all)return null`],
 ["const [s,x]=await Promise.all([unpack(cfg.snap),unpack(cfg.scan),recent()])",String.raw`const [s,x,extra]=await Promise.all([unpack(cfg.snap),unpack(cfg.scan),cfg.firstBand===1?null:loadFirst().catch(()=>null),recent()])
    const overlay=extra||x.firstBand
    if(overlay?.src===cfg.src&&overlay.version===1&&overlay.rows){
    let count=0
    for(const q of s.S){
     const row=overlay.rows[q.k];if(!row)continue
     const {back,dirs,anchors,events,...fields}=row
     required(q.why&&!q.b.length&&!q.w.length&&q.live&&(q.o==null||q.o===row.o)&&row.b.length&&row.w.length&&row.b[0][6]===row.w[0][0]&&events&&x.scan[q.k])
     Object.assign(q,fields,{recovered:true})
     const base=x.scan[q.k]
     base[1]=back;base[2]=dirs;base[6]=anchors;x.actions[q.k]=events;count++
    }
    required(count===Object.keys(overlay.rows).length)
    }else{
     const el=document.getElementById('stockTypes')
     if(el)el.title='补带未加载，当前为原收盘结果。刷新重试。'
     const msg=document.createElement('button')
     msg.textContent='补带未加载 · 当前为原收盘结果，点此刷新'
     msg.style.cssText='font-size:12px;color:#bf6e16;background:transparent;border:0;cursor:pointer'
     msg.onclick=()=>location.reload()
     document.getElementById('tabs').after(msg)
    }`],
 ["add([anchors[ix++],w[0],'o',j+1,w[1]])","add([anchors[ix++],w[0],q.recovered&&!j&&q.o!==w[0]?'y':'o',j+1,w[1]])"],
 ["let cat=exactCats.find","const exactCats=getCats();let cat=exactCats.find"],
 ["^[ulopasrfgvb]","^[ulopaysrfgvb]"],
 ["const groupFor={u:'band'","const groupFor={y:'wave',u:'band'"],
 ["const nameKey=(k,j)=>({u:","const nameKey=(k,j)=>({y:'B1 起点',u:"],
 ["['波次','opa']","['波次','opay']"],
 ["if(optsChart.alt)for(let i of q.alt||[])","if(q.recovered&&q.b[0][6]!==q.o&&q.b[0][2]<=end){const i=q.b[0][6];put(i,a[i][4],navy,'B1 起点  '+px(a[i][4])+'\\n'+dates(q,i),'ring',0,4.4)}\n if(optsChart.alt)for(let i of q.alt||[])"],
 ["'<br>默认主带 B'+(q.v.fi+1)","(q.recovered?'<br>B1 起点 '+dates(q,q.b[0][6])+'　'+px(q.b[0][0])+' – '+px(q.b[0][1])+' 元':'')+'<br>默认主带 B'+(q.v.fi+1)"],
 ["保留已回调个股。'","保留已回调个股。原起点未成带时，从后续独立下跌中补首个有效 B1，原起点继续计时。无起点时可自上市第 21 根起复核。补出的 B1 从成带日开始计两根收盘。局部带不单独入选。'"]
];

// Only constant presentation code is compressed. Session data is never part of this dictionary.
// Private, read-only presentation data. No client-supplied origin, no user
// data sent upstream, no write-through to daily releases or private snapshots.
const quoteMemo=new Map();
async function quoteRead(id,ttl,load){
 const found=quoteMemo.get(id);
 if(found?.until>Date.now())return found.promise;
 const entry={until:Date.now()+ttl};
 entry.promise=Promise.resolve().then(load).then(x=>{
  if(!x||x.rows?.length===0)entry.until=Date.now()+12000;
  return x
 }).catch(()=>{entry.until=Date.now()+5000;return null});
 quoteMemo.delete(id);quoteMemo.set(id,entry);
 while(quoteMemo.size>192)quoteMemo.delete(quoteMemo.keys().next().value);
 return entry.promise
}
const equityKey=k=>/^(?:sh6|sz[03])[0-9]{5}$/.test(k);
const indexKey=k=>/^(?:sh0\d{5}|sz399\d{3}|sh(?:51|56)\d{4}|sz159\d{3}|sh9\d{5}|hk(?:HSI|HSTECH|HSCEI|HSHDYI|HSSCHKY))$/.test(k);
const qDate=()=>new Date(Date.now()+28800000).toISOString().slice(0,10);
async function publicJSON(url,ref,max){
 const cc=new AbortController(),timer=setTimeout(()=>cc.abort(),5300);
 try{
  const r=await fetch(url,{signal:cc.signal,credentials:'omit',redirect:'error',headers:{Referer:ref,Accept:'application/json,*/*','User-Agent':'Mozilla/5.0'}});
  if(!r.ok||Number(r.headers.get('content-length'))>max)return null;
  const b=Buffer.from(await r.arrayBuffer());
  if(b.length>max)return null;
  return JSON.parse(b.toString('utf8'))
 }finally{clearTimeout(timer)}
}
function amountRows(a,k,end){
 const list=a?.find?.(v=>v?.code==='cn_'+k.slice(2)&&v.status===0)?.hq;
 if(!Array.isArray(list)||list.length>4000)return null;
 const dates=new Set(),rows=[];
 for(const r of list){
  if(!Array.isArray(r))continue;
  const [d,,,,,lo,hi,lots,wan]=r,v=Number(lots),w=Number(wan);
  if(!/^\d{4}-\d\d-\d\d$/.test(d)||d>end||!(v>0&&w>0&&+lo>0&&+hi>=+lo)||!Number.isFinite(v+w)||dates.has(d))continue;
  // Unadjusted OHLC and provider turnover (10k CNY). Volumes rounded to a lot.
  if(w*100<(v-1)*(lo-.011)-1||w*100>(v+1)*(+hi+.011)+1)continue;
  dates.add(d);rows.push([d,v,w])
 }
 return rows.length?{k,end,rows}:null
}
async function fetchAmounts(k,end){
 const start=(+end.slice(0,4)-4)+'0101';
 const url='https://q.stock.sohu.com/hisHq?code=cn_'+k.slice(2)+'&start='+start+'&end='+end.replaceAll('-','')+'&order=D&period=d&stat=0';
 for(let i=0;i<2;i++)try{
  const data=amountRows(await publicJSON(url,'https://q.stock.sohu.com/',640000),k,end);
  if(data)return data
 }catch{}
 return null
}
function minuteRows(a,k){
 const q=a?.data?.[k],t=q?.data,date=t?.date?.replace?.(/^(\d{4})(\d\d)(\d\d)$/,'$1-$2-$3'),prev=Number(q?.qt?.[k]?.[4]);
 if(!/^\d{4}-\d\d-\d\d$/.test(date)||!Number.isFinite(prev)||prev<=0||!Array.isArray(t.data)||t.data.length>480)return null;
 const points=[],hk=k.startsWith('hk');let prior='',amt=0;
 for(const row of t.data){
  const [tm,px,,money]=String(row).split(/\s+/),v=+px,m=+money;
  if(!/^\d\d[0-5]\d$/.test(tm)||tm<=prior||tm<'0930'||tm>(hk?'1615':'1501')||!(v>0&&Number.isFinite(v)))continue;
  const ok=!hk&&m>0&&m>=amt&&Number.isFinite(m);
  points.push([tm.slice(0,2)+':'+tm.slice(2),v,ok?m:null]);
  prior=tm;if(ok)amt=m
 }
 return points.length?{key:k,date,prev,points}:null
}
async function readMinutes(k){
 const url='https://web.ifzq.gtimg.cn/appstock/app/minute/query?code='+k;
 return minuteRows(await publicJSON(url,'https://gu.qq.com/',240000),k)
}
async function moduleReader(s,sess){
 const rel=(await get(s,'current'))?.release;
 return relOK(rel)&&mayRead(await loadManifest(s,rel),sess.uid)
}

;
// Quote timestamps are source timestamps. No trading date or price is synthesized
// from collection time. Keep separate from the authoritative macro history.
async function macroFetch(){
 const rows=new Map(),cn='Asia/Shanghai',ny='America/New_York',hk='Asia/Hong_Kong',
  domestic='SH000001 SH000016 SH000300 SH000510 SH000985 SH000922 SH000825 SH000015 SZ399986 SZ399001 SZ399006 SH000688 SH000905 SH000852 SH515080 SH563080 SZ159352 SZ159531 SH563020 SH512820'.split(' '),
  hkKeys='HSI HSCEI HSTECH HSHDYI HSSCHKY'.split(' '),
  us={'.INX':'SPX','.IXIC':'IXIC','.DJI':'DJI','.NDX':'NDX','.HXC':'HXC','.SOX':'SOX'},
  xq={...us,...Object.fromEntries([...domestic,'CSI930050','CSI932000'].map(s=>[s,s.slice(-6)])),...Object.fromEntries(hkKeys.map(s=>['HK'+s,s]))},
  global={KS11:'KOSPI',KS200:'KOSPI200',KQ11:'KOSDAQ',N225:'N225',TWII:'TWII',NSEI:'NIFTY',STOXX50E:'SX5E',GDAXI:'DAX',FTSE:'FTSE',FCHI:'CAC40',VIX:'VIX',RUT:'RUT',MOVE:'MOVE'},
  cb={...Object.fromEntries(Object.entries(global).map(([s,k])=>['.'+s,k])),'.FTXIN9':'FTSE-A50','.DXY':'DXY',US2Y:'US2Y',US10Y:'US10Y',US30Y:'US30Y'},
  fx={fx_susdcnh:'USD/CNH',fx_susdjpy:'USD/JPY',fx_susdkrw:'USD/KRW'},hf={hf_XAU:'XAU/USD',hf_SI:'SI',hf_HG:'HG',hf_CL:'WTI',hf_OIL:'BRENT'},
  sina=[...domestic.map(s=>s.toLowerCase()),...hkKeys.map(s=>'rt_hk'+s),...Object.keys(fx),...Object.keys(hf)],
  zone={KOSPI:'Asia/Seoul',KOSPI200:'Asia/Seoul',KOSDAQ:'Asia/Seoul',TWII:'Asia/Taipei',N225:'Asia/Tokyo',NIFTY:'Asia/Kolkata',SX5E:'Europe/Berlin',DAX:'Europe/Berlin',FTSE:'Europe/London',CAC40:'Europe/Paris','FTSE-A50':cn,VIX:'America/Chicago',BRENT:'Europe/London'}
 function add(k,ms,tz,o,h,l,c,prev,src){
  if(!k||!Number.isFinite(ms)||ms>Date.now()+90000||ms<Date.now()-7*864e5||![c,h,l,prev].every(x=>Number.isFinite(x)&&x>0)||c<l||c>h)return
  if(!(Number.isFinite(o)&&o>=l&&o<=h))o=null
  const at=new Date(ms).toISOString(),a=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(ms).map(v=>[v.type,v.value]))
  const d=a.year+'-'+a.month+'-'+a.day,time=a.hour+':'+a.minute,old=rows.get(k)
  if(!old||old.at<at)rows.set(k,{k,d,time,at,o,h,l,c,prev,src})
 }
 const get=async(url,referer)=>{
  const r=await fetch(url,{headers:{'User-Agent':'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',...(referer?{Referer:referer}:{})},signal:AbortSignal.timeout(7500),redirect:'error'})
  if(!r.ok||+r.headers.get('content-length')>262144)throw Error('quotes')
  return r
 }
 const tasks=[
 async()=>{
  const r=await get('https://stock.xueqiu.com/v5/stock/realtime/quotec.json?symbol='+Object.keys(xq).join(','))
  for(const q of (await r.json()).data||[])if(Object.hasOwn(xq,q.symbol))add(xq[q.symbol],q.timestamp,us[q.symbol]?ny:q.symbol.startsWith('HK')?hk:cn,q.open,q.high,q.low,q.current,q.last_close,'xueqiu')
 },
 async()=>{
  const r=await get('https://hq.sinajs.cn/list='+sina.join(','),'https://finance.sina.com.cn/')
  for(const [,s,b]of(await r.text()).matchAll(/hq_str_(\w+)="([^"]+)"/g)){
   if(!sina.includes(s))continue
   const a=b.split(','),ms=(i,j)=>Date.parse(String(a[i]).replaceAll('/','-')+'T'+a[j]+'+08:00')
   if(s.startsWith('rt_hk'))add(s.slice(5),ms(17,18),hk,+a[2],+a[4],+a[5],+a[6],+a[3],'sina')
   else if(fx[s])add(fx[s],ms(17,0),cn,+a[5],+a[6],+a[7],+a[8],+a[3],'sina')
   else if(hf[s]){
    // Sino feed reports COMEX copper in cents/lb, archive in dollars/lb.
    const p=i=>+a[i]/(s==='hf_HG'?100:1)
    add(hf[s],ms(12,6),zone[hf[s]]||ny,p(8),p(4),p(5),p(0),p(7),'sina')
   }else add(s.slice(2),ms(30,31),cn,+a[1],+a[4],+a[5],+a[3],+a[2],'sina')
  }
 },
 async()=>{
  const r=await get('https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols='+Object.keys(cb).join('%7C')+'&requestMethod=quick&output=json&noform=1')
  const n=x=>+String(x).replace(/[,%]/g,'')
  for(const q of (await r.json()).FormattedQuoteResult.FormattedQuote){
   const k=cb[q.symbol]
   if(!Object.hasOwn(cb,q.symbol)||q.code!==0||q.type!==(k.startsWith('US')?'BOND':'INDEX')||!/^\d{4}-\d\d-\d\dT.+[+-]\d{4}$/.test(q.last_time))continue
   add(k,Date.parse(q.last_time),zone[k]||ny,n(q.open),n(q.high),n(q.low),n(q.last),n(q.previous_day_closing),'cnbc')
  }
 },
 async()=>{
  // Spark carries no opening price. Use a null if no corroborated open.
  const r=await get('https://query1.finance.yahoo.com/v7/finance/spark?symbols='+Object.keys(global).map(k=>'%5E'+k).join(',')+'&range=1d&interval=1d')
  for(const q of (await r.json()).spark.result||[]){
   const m=q.response?.[0]?.meta,s=q.symbol.slice(1)
   if(!Object.hasOwn(global,s)||m?.instrumentType!=='INDEX'||m.symbol!=='^'+s)continue
   const k=global[s]
   add(k,m.regularMarketTime*1000,zone[k]||ny,null,m.regularMarketDayHigh,m.regularMarketDayLow,m.regularMarketPrice,m.chartPreviousClose,'yahoo')
  }
 }]
 await Promise.allSettled(tasks.map(f=>f()))
 return {rows:[...rows.values()].sort((a,b)=>a.k.localeCompare(b.k)),fetchedAt:new Date().toISOString()}
}

;
// Private watch layout stores only the two mode numbers. Never persist selected names or memberships.
const watchEdits=[
 ["function collectionTools(){",String.raw`const wgModes=[0,0,0,0]
let wgNames=[],wgLabels=new Map(),wgSizes=new Map()
function wgTags(q,m){
 const t=m===1?[q.ind[1]]:q.tags
 return t?.[0]?[...new Set(t)]:[m===1?'未分板块':'暂无题材']
}
function wgPass(q){
 const k=panels().wgPick
 return !k||wgTags(q,wgModes[view]).includes(k)
}
function wgRows(){
 const m=wgModes[view]
 if(!m)return perform()
 const p=panels(),v=p.wgPick
 let a
 p.wgPick=''
 try{a=perform()}finally{p.wgPick=v}
 const totals=new Map(),buckets=new Map()
 wgLabels.clear();wgSizes.clear()
 for(const q of a){
  const names=wgTags(q,m)
  for(const k of names)totals.set(k,(totals.get(k)||0)+1)
  if(v&&!names.includes(v))continue
  const k=v||(m===2&&(F().topic||recentStockThemes(q,1)[0]?.name))||names[0]
  if(!buckets.has(k))buckets.set(k,[])
  buckets.get(k).push(q);wgLabels.set(q,k)
 }
 if(v&&!totals.has(v))totals.set(v,0)
 const order=([x,n],[y,r])=>r-n||x.localeCompare(y,'zh')
 wgNames=[['','全部'+(m===1?'板块':'题材')+' · '+a.length],...[...totals].sort(order).map(([k,n])=>[k,k+' · '+n])]
 for(const [k,list] of buckets)wgSizes.set(k,list.length)
 return [...wgSizes].sort(order).flatMap(([k])=>buckets.get(k))
}
function wgTools(){
 if(watch5.table)return ''
 const m=wgModes[view],hint=m===2?'总览按近5日热度最高的题材归组，每股只列一次。选择具体题材可看全部归属股。':'按当前匹配数分组，组内沿用原排序'
 return '<div id="wgTools"><div class="segments" role="group" aria-label="收藏排列">'+['全部','按板块','按题材'].map((t,i)=>'<button data-wgmode="'+i+'" aria-pressed="'+(i===m)+'">'+t+'</button>').join('')+'</div>'+
 (m?'<select id="wgPick" aria-label="选择收藏'+(m===1?'板块':'题材')+'" title="'+hint+'">'+opts(wgNames,panels().wgPick||'')+'</select>':'')+'</div>'
}
function wgLabel(q,prev,grid=false){
 if(!wgModes[view])return ''
 const k=wgLabels.get(q)
 if(!k||!grid&&k===wgLabels.get(prev))return ''
 return '<button class="wgTitle" data-wgname="'+esc(k)+'" title="'+esc(k)+' · '+(panels().wgPick?'恢复全部':'查看全部归属股')+'">'+esc(k)+(grid?'':' · '+wgSizes.get(k))+'</button>'
}
function wgPick(k){
 panels().wgPick=k
 changeFilter()
}
const wgStyle=document.createElement('style')
wgStyle.textContent='#collection{flex-wrap:wrap}#wgTools{display:flex;gap:6px;align-items:center;min-width:0;flex-wrap:wrap;margin-right:auto}#wgTools select{max-width:min(210px,44vw);height:32px;font-size:var(--type-body)}.wgTitle{font-size:var(--type-caption);font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--blue);display:block;text-align:left}#list .wgTitle{width:100%;background:var(--work-support);padding:5px 9px}.compareCaption .wgTitle{max-width:38%;padding:0}@media(max-width:900px){#wgTools{order:3;width:100%}}'
document.head.append(wgStyle)
function collectionTools(){`],
 ["if(watch&&!inStage(q))return false","if(watch&&(!inStage(q)||!wgPass(q)))return false"],
 ["rows=perform()","rows=wgRows()"],
 ["${watch5.tab()}</div>","${watch5.tab()}</div>${wgTools()}"],
 ['visibleRows().map(q=>`<div class="stock ','visibleRows().map((q,i,a)=>`${wgLabel(q,a[i-1])}<div class="stock '],
 ['<div class="compareCaption"><span','<div class="compareCaption">${wgLabel(q,null,true)}<span'],
 ["function reset(){filters[stageIndex()]", "function reset(){panels().wgPick='';filters[stageIndex()]"],
 ["if([2,3].includes(p.cols))gridState.cols=p.cols","if([2,3].includes(p.cols))gridState.cols=p.cols\n  for(let v of [2,3])if([1,2].includes(p.wg?.[v-2]))wgModes[v]=p.wg[v-2]"],
 ["sizes:pageSizes,period:gridState.period","wg:wgModes.slice(2),sizes:pageSizes,period:gridState.period"],
 ["if('move'in d)return changeStage(d.move)",String.raw`if('wgmode'in d){wgModes[view]=+d.wgmode;storePrefs();return wgPick('')}
 if('wgname'in d)return wgPick(panels().wgPick===d.wgname?'':d.wgname)
 if('move'in d)return changeStage(d.move)`],
 ["if(id==='themeSelect')return applyTheme(v)","if(id==='wgPick')return wgPick(v)\n if(id==='themeSelect')return applyTheme(v)"]
];

;
const stockLiveEdits=[
 ["const metric={cap:","// Only project observations on top of the last confirmed wave. Never mutate the tape.\nlet quoteFrame,quoteMemo\nfunction stockNow(q){\n const frame=mdFeed.data\n if(quoteFrame!==frame){quoteFrame=frame;quoteMemo=new WeakMap()}\n if(frame&&quoteMemo.has(q))return quoteMemo.get(q)\n const v={peak:q.hiNow,age:q.pAge,drawdown:q.back==null?null:-q.back,high:null,low:null}\n if(!frame)return v\n const row=mdFeed.provisional(q)?.row\n if(!row)v.drawdown=null\n else{\n  const [,,z,h,l]=row,e=last(q.data||[])?.edge\n  v.high=h;v.low=l\n  if(v.peak!=null&&e>0)v.peak=Math.max(v.peak,diffP(h,e))\n  if(q.back!=null&&q.back>-100){\n   const high=q.z/(1+q.back/100)\n   if(h>high+1e-7)v.age=0\n   v.drawdown=Math.max(0,-diffP(z,Math.max(h,high)))\n  }\n }\n if(q.pAge!==undefined)quoteMemo.set(q,v)\n return v\n}\nconst traded=q=>q.live||mdFeed.show(q.k)?.r!=null\nconst metric={cap:"],
 ["cur:q=>q.hiNow,adjust:q=>q.pAge","cur:q=>stockNow(q).peak,adjust:q=>stockNow(q).age"],
 ["drop:q=>mdFeed.drawdown(q)","drop:q=>stockNow(q).drawdown"],
 ["['距本波高点',q.pAge,'根']","['距本波高点',stockNow(q).age,'根']"],
 ["pc(q.hiPast)+' / '+pc(q.hiNow)","pc(q.hiPast)+' / '+pc(stockNow(q).peak)"],
 ["title=\"距本波高点的日 K 根数\">峰后 <b>${num(q.pAge)}","title=\"距本波高点的日 K 根数，盘中新高时为 0\">峰后 <b>${num(stockNow(q).age)}"],
 ["根</span><span>峰后 <b>${num(q.pAge)}","根</span><span>峰后 <b>${num(stockNow(q).age)}"],
 ["pc(q.data[j]?.peak)","pc(j===q.w.length-1?stockNow(q).peak:q.data[j]?.peak)"],
 ["历史比较按各波最高突破计算，本波仍在进行。","历史比较按各波最高突破计算，本波仍在进行。'+(mdFeed.data?'本波最高含盘中，分波与时长按收盘。':'')+'"],
 ["['总市值',q.cap.toFixed(1)","['收盘市值',q.cap.toFixed(1)"],
 ["['cap','总市值最高']","['cap','收盘市值最高']"],
 [" · 市值 ${q.cap.toFixed(1)}亿"," · 收盘市值 ${q.cap.toFixed(1)}亿"],
 ["<span>市值 ${q.cap.toLocaleString","<span>收盘市值 ${q.cap.toLocaleString"],
 ["['最新成交日',q.last,'']","['最新成交日',mdFeed.show(q.k)?.r!=null?mdFeed.stamp().date:q.last,'']"],
 ["${!q.live?'<span>最后成交 '+q.last+'</span>':q.nbar===1?","${!traded(q)?'<span>最后成交 '+q.last+'</span>':q.nbar===1&&!mdFeed.data?"],
 ["<p>总市值 ${q.cap.toFixed(2)}","${mdFeed.data?'<p>'+esc(mdFeed.caption())+'　'+(mdFeed.show(q.k)?.r!=null?mdFeed.show(q.k).close.toFixed(2)+' 元　'+pc(mdFeed.show(q.k).r)+(mdFeed.show(q.k).amt!=null?'　成交 '+mdFeed.show(q.k).amt.toFixed(2)+' 亿':''):esc(mdFeed.show(q.k)?.note||'无有效报价'))+'</p>':''}\n <p>收盘市值 ${q.cap.toFixed(2)}"],
 ["if(!q.live)return false\n prepareStock(q)","if(!traded(q))return false\n prepareStock(q)"],
 ["||required&&!q.live)continue","||required&&!traded(q))continue"],
 ["let scope=S.filter(q=>q.live&&baseMatch(q,F()))","let scope=S.filter(q=>traded(q)&&baseMatch(q,F()))"],
 ["if(!q.v.w||!q.live)return","if(!q.v.w||!traded(q))return"],
 ["esc(q.live?q.why:'停牌 · 最后成交 '+q.last)","esc(traded(q)?q.why:'停牌 · 最后成交 '+q.last)"],
 ["if(opened==='matrix')$('modalBody').innerHTML=matrixHTML()","if(opened==='facts'){\n  if(!q||q!==current)closePop()\n  else{const y=$('modalBody').scrollTop;facts(q);$('modalBody').scrollTop=y}\n }\n if(opened==='matrix')$('modalBody').innerHTML=matrixHTML()"],
 ["// Project only distance and the distance-only 'near' predicate. No new close,\n // OHLC, breakout, touch, duration or other daily confirmation is generated.","// Price, proximity and touch are observable intraday. All close confirmations stay intact."],
 ["  let tags=t.tags\n  if(near!==tags.includes('near')){\n   tags=tags.filter(k=>k!=='near')\n   if(near){tags.push('near');tags.sort((a,b)=>priority.indexOf(a)-priority.indexOf(b))}\n  }","  const live=stockNow(q),touch=live.low!=null&&live.low<=x+1e-7&&live.high>=x-1e-7\n  let tags=t.tags\n  if(near!==tags.includes('near')||touch!==tags.includes('touch')){\n   tags=tags.filter(k=>k!=='near'&&k!=='touch')\n   if(near)tags.push('near')\n   if(touch)tags.push('touch')\n   tags.sort((a,b)=>priority.indexOf(a)-priority.indexOf(b))\n  }"],
 ["function refDay(r,g,q){","// Keep N confirmed days and put a separate observation first. Never satisfy\n// \"all on same day\" with today's touch plus yesterday's confirmed action.\nconst spotTag=k=>k==='near'||k==='touch'\nfunction pointDays(q,r,days){\n if(days===1)return [mdFeed.point(q,r)]\n const rows=r.window(days)\n if(!mdFeed.data||stockNow(q).low==null)return rows\n const {n,gap,dist,tags}=mdFeed.point(q,r)\n const live=tags.filter(spotTag)\n return [{n,spot:true,intraOnly:true,gap,dist,tags:live,first:live[0]},...rows]\n}\nfunction refDay(r,g,q){\n if(mdFeed.data&&g.days===1&&g.all&&g.acts.some(spotTag)&&g.acts.some(k=>!spotTag(k)))return"],
 ["for(let t of (g.days>1?r.window(g.days):[mdFeed.point(q,r)])){","for(let t of pointDays(q,r,g.days)){\n  if(t.intraOnly&&!t.tags.length&&!('dist'in g.ranges||'gap'in g.ranges))continue"],
 ["for(let t of (matrixDays===1?[mdFeed.point(q,r)]:r.window(matrixDays))){","for(let t of pointDays(q,r,matrixDays)){"],
 ["found=true;let id=r.no+'_'+t.n","found=true;let id=r.no+'_'+t.n+(t.intraOnly?'_live':'')"],
 ["hit.sort((a,b)=>b.t.n-a.t.n||byUrgency(a)","hit.sort((a,b)=>b.t.n-a.t.n||Number(!!b.t.spot)-Number(!!a.t.spot)||byUrgency(a)"],
 ["const showTag=(h,q)=>tag(brief(h.points[0],h.t),tone(h.points[0]))","const showTag=(h,q)=>h.points.length?tag(brief(h.points[0],h.t),tone(h.points[0])):tag('盘中')"],
 ["const hitDates=(q,h)=>h.t.n===q.i?'':","const hitDates=(q,h)=>h.t.n===q.i&&(!mdFeed.data||h.t.spot)?'':"],
 ["${shortDay(q,t.n)}</small></span>","${t.spot?mdFeed.stamp()?.date.slice(5):shortDay(q,t.n)}</small></span>"],
 ["let duration=t.below?","let duration=t.intraOnly?'':t.below?"],
 ["data-date=\"${t.n}\" class=\"eventRow ${r.p===q.pt&&t.n===q.shown.t.n?","data-date=\"${t.n}\" data-spot=\"${+!!t.spot}\" class=\"eventRow ${r.p===q.pt&&t.n===q.shown.t.n&&!!t.spot===!!q.shown.t.spot?"],
 ["data-date=\"${x.t.n}\" title=\"切换日 K 对照线\"","data-date=\"${x.t.n}\" data-spot=\"${+!!x.t.spot}\" title=\"切换日 K 对照线\""],
 ["${brief(x.points[0],x.t)}</b></button>","${x.points.length?brief(x.points[0],x.t):'盘中'}</b></button>"],
 ["function setHit(no,n){","function setHit(no,n,spot){"],
 ["h=>h.r===r&&(n==null||h.t.n===n)","h=>h.r===r&&(n==null||h.t.n===n&&(spot==null||!!h.t.spot===spot))"],
 ["if(n==null||pointScope==='all'||!rulesFor(F()).length)t=mdFeed.point(q,r,t)","if(n==null||spot)t=mdFeed.point(q,r,t)"],
 ["setHit(+d.hit,d.date?+d.date:null)","setHit(+d.hit,d.date?+d.date:null,d.spot==null?null:d.spot==='1')"],
 ["h=>h.r.id===chosen.r.id&&h.t.n===chosen.t.n","h=>h.r.id===chosen.r.id&&h.t.n===chosen.t.n&&!!h.t.spot===!!chosen.t.spot"],
 ["m=>m.r===h.r&&m.t.n===h.t.n","m=>m.r===h.r&&m.t.n===h.t.n&&!!m.t.spot===!!h.t.spot"],
 ["if(hit)focusHit(current,hit)","if(hit)focusHit(current,hitList(current).find(m=>m.r===hit.r&&m.t.n===hit.t.n&&!!m.t.spot===!!hit.t.spot)||(hit.t.n===current.i?mdFeed.hit(current,hit.r):hit))"],
 ["盘中距离按行情前收折算到日 K 基准。接近看现价，其他动作看已收盘日 K。","盘中距离和接近看现价，触及看当日高低，确认动作与连续根数用收盘。"],
 ["${mdFeed.data?'收盘动作':'对应动作'}","对应动作"],
 ["mdFeed.data&&g.days===1?'距离和接近看盘中，动作与根数看收盘。'","mdFeed.data?'距离、接近和触及含盘中，多日另查所选根数的收盘记录。'"],
 ["默认符合任一动作即可。悬停看定义。","${mdFeed.data?'接近、触及含盘中，确认动作按收盘。':'默认符合任一动作即可。悬停看定义。'}"],
 [" pop('why',q.n+' · '+r.name+' '+px(p[0]),"," const snap=t.spot&&mdFeed.provisional(q)\n if(snap){const [,,z,h,l]=snap.row;table+='<tr><td>'+snap.date+' 盘中</td><td>'+px(l)+'</td><td>'+px(h)+'</td><td>'+px(z)+'</td><td>'+mdFeed.signed(t)+'</td></tr>'}\n pop('why',q.n+' · '+r.name+' '+px(p[0]),"],
 ["<th>低</th><th>高</th><th>收</th><th>相对位置</th>","<th>低</th><th>高</th><th>${snap?'收 / 现':'收'}</th><th>相对位置</th>"],
 ["${stash.days[stash.idx-4+i].d}　${heatLabel[i]}","${mdFeed.data&&i===4?mdFeed.stamp().date+' '+mdFeed.stamp().slot:stash.days[stash.idx-4+i+(mdFeed.data?1:0)].d}　${heatLabel[i]}"],
 ["<span>${day} 收盘</span><span>${active?'组内名次显示昨日 → 今日'","<span>${mdFeed.data?esc(mdFeed.caption()):day+' 收盘'}</span><span>${active?'组内名次显示昨日 → 今日'"],
 ["<span>近 5 日色块为每日超额，数字为跑赢天数</span>","<span>${mdFeed.data?'近 5 日含盘中，热度按快照估算':'近 5 日色块为每日超额，数字为跑赢天数'}</span>"],
 ["title=\"${fields[k][1]}\"","title=\"${mdFeed.data&&k==='ds'?'较上次收盘份额变化，百分点':fields[k][1]}\""],
 [" view=j;gridState.detail=false\n render(false,false)"," if(RD.selected()<day){\n  if(j===1)mdFeed.suspend()\n  else if(view===1&&!bridge)mdFeed.choose('')\n }\n view=j;gridState.detail=false\n render(false,false)"],
 ["view=v;gridState=cfg.grid;backTable=cfg.back","if(!mdFeed.data&&RD.selected()<day)mdFeed.choose('')\n   view=v;gridState=cfg.grid;backTable=cfg.back"],
 ["changed:'今日有动作',steady:'今天无新动作'","changed:'收盘有动作',steady:'收盘无新动作'"],
 ["「今日有动作」包括收盘越线","「收盘有动作」包括收盘越线"],
 ["${q.changed?'今日有动作':'无新动作'}","${day} 收盘 · ${q.changed?'有动作':'无新动作'}"],
 ["单日按所选行情，历史多日按对应收盘。距该位不超过 1%。","所选行情距该位不超过 1%。多日回看含盘中及各日收盘。"],
 ["只计算已完成波次，本波单独看。","只计算已完成波次，本波的最高突破、回撤计入有效盘中报价。盘中新高时峰后为 0，分波及其他时长以收盘为准。"],
 ["同组的动作、价格距离和时长在同一个位置、同一天判断。","单日按最新报价查距离、接近和触及。确认动作与连续根数按收盘。盘中与收盘动作不合并为同日全部命中。多日回看包含盘中和指定根数的收盘记录。"],
 ["${mdFeed.data?'接近、触及含盘中，确认动作按收盘。'","${mdFeed.data?'接近、触及含盘中，确认动作按收盘。跨日组合请分组。'"]
];

;
// RD owns a view-only session. The official packet, stock bars, ranks and
// database stride stay fixed. Replace (never append twice) when the slot changes.
const marketLiveEdits=[
 ['RD.selected()===day','RD.selected()>=day'],
 ['const base=row.share,basePos=row.pos',`if(row.five?.length===5){
   v.five=[...row.five.slice(1),a.x]
   v.days5=v.five.every(Number.isFinite)?v.five.filter(n=>n>0).length:null
  }
  v.rank5=a.rank5??null
  const base=row.share,basePos=row.pos`],
 ['days=db.tape.days;start=db.start','days=db.tape.days.slice();start=db.start'],
 ['now=()=>idx===lastI,ds=()=>days[idx].d','now=()=>idx>=lastI,ds=()=>(days[idx]||days[lastI]).d'],
 ["const intr=()=>now()&&mdFeed.data&&!clock&&deskMode!=='legacy'?mdFeed.data:null",`let frameLive=null,liveRows=[]
 const intr=()=>idx>lastI&&deskMode!=='legacy'?frameLive:null
 function syncTape(){
  const live=now()&&!clock&&deskMode!=='legacy'?mdFeed.data:null
  if(live===frameLive){if(live)idx=lastI+1;else if(idx>lastI)idx=lastI;return}
  days.length=lastI+1;idx=Math.min(idx,lastI);liveRows=[];frameLive=live
  delete cache[lastI+1];studies.clear();ranges.clear();evidence5.clear();h5cache.clear();h5Ranked.clear()
  if(!live){if(state.from>lastI)state.from=null;return}
  const last=days[lastI],prior=new Map(last.list.filter(t=>t[1]>0).map(t=>[t[0],t[1]]))
  const d={...live.market,d:live.item.date,list:[],ladder:[],style:{},co:[]}
  const styles={ten:[],twenty:[],cheap:[],exp:[],revive:[],hot:[],cold:[]},opens=[],one=[],neg=[]
  const prevs=live.values.map(v=>v.raw.prev_close).filter(p=>p>0).sort((a,b)=>a-b)
  const quant=q=>{const z=(prevs.length-1)*q,j=Math.floor(z);return prevs[j]+(prevs[Math.ceil(z)]-prevs[j])*(z-j)}
  const cheap=quant(.2),exp=quant(.8)
  for(const v of live.values){
   if(v.r==null)continue
   styles[/^(sh68|sz30)/.test(v.k)?'twenty':'ten'].push(v.r)
   const p=v.raw.prev_close,q=qOf(v.id),a=q._last
   if(p>0&&p<=cheap)styles.cheap.push(v.r)
   if(p>=exp)styles.exp.push(v.r)
   if(q.live&&q.ref>0&&q.z<.95*q.ref)styles.revive.push(v.r)
   if(a?.length>=6&&a.at(-6)[0]===D.length-6&&a.at(-1)[0]===D.length-1){
    let rises=0,drops=0
    for(let t=1;t<=5;t++){
     const diff=a.at(-t)[2]-(t===1?q.ref:a.at(-t-1)[2])
     if(diff>0)rises++;if(diff<0)drops++
    }
    if(rises>=4)styles.hot.push(v.r)
    if(drops>=4)styles.cold.push(v.r)
   }
   const h=v.height||0,y=prior.get(v.id)||0
   if(!(h||y||v.dn||v.broken))continue
   const o=v.raw.open>0&&v.raw.prev_close>0?(v.raw.open/v.raw.prev_close-1)*100:null
   if(y&&o!=null)opens.push(o)
   if(y===1)one.push(h?100:0)
   if(h)d.ladder[h-1]=(d.ladder[h-1]||0)+1
   d.list.push([v.id,h,y,(v.dn?1:0)|(v.broken?2:0),v.r,o,v.amt])
  }
  for(const [k,a] of Object.entries(styles))if(a.length){
   a.sort((a,b)=>a-b);d.style[k]=[a.length,null,(a[(a.length-1)>>1]+a[a.length>>1])/2]
  }
  const avg=a=>a.length?a.reduce((s,t)=>s+t,0)/a.length:null
  for(const [id,,,f] of last.list)if((f&1)&&live.values[id].r!=null)neg.push(live.values[id].r)
  d.open=avg(opens);d.grad1=avg(one);d.co[7]=[neg.length,null,null,avg(neg)]
  days.push(d);idx=lastI+1
 }
 function currentGroup(j){
  if(liveRows[j])return liveRows[j]
  const a=read(j,lastI),live=intr(),ok=!!a.ok&&live.groups[j].n>=10
  const r=mdFeed.project({...a,i:idx,ok},members({j,ok}))
  const t=Array.from({length:20},(_,k)=>read(j,lastI-k))
  const extra=n=>r.x!=null&&t.slice(0,n-1).every(v=>v.x!=null)?t.slice(0,n-1).reduce((s,v)=>s+v.x,r.x):null
  r.x5=extra(5);r.x20=extra(20)
  const prior=t.every(v=>v.share!=null)?t.reduce((s,v)=>s+v.share,0)/20:null
  r.amt=prior&&r.share!=null?r.share/prior:null
  r.rel=r.ret!=null&&a.rel!=null?a.rel+Math.log1p(r.ret/100)-Math.log1p(live.market.mean/100):null
  if(!ok)r.rest=null
  return liveRows[j]=r
 }`],
 ["const livePane=()=>!!intr()&&['pulse','market','flow','team'].includes(state.pane)","const livePane=()=>!!intr()"],
 ['const quoteRow=x=>mdFeed.project(x,members(x))',''],
 ['if(livePane())rows=rows.map(quoteRow)',''],
 ['const g=groups[x.j];if(intr())x=quoteRow(x)','const g=groups[x.j]'],
 ['panelChart(x)+relative(intr()?quoteRow(x):x)','panelChart(x)+relative(x)'],
 ['if(!now()||clock)return\n  if(intr()', 'if(!now()||clock)return\n  syncTape()\n  if(intr()'],
 ['let a=db.rows[j*days.length+i],x={j,i}','if(i>lastI)return currentGroup(j)\n  let a=db.rows[j*(lastI+1)+i],x={j,i}'],
 ['function isValid(id,i=idx){return !!','function isValid(id,i=idx){if(i>lastI)return intr()?.values[id]?.r!=null;return !!'],
 ['function gather(){\n  let memo=cache[idx]','function gather(){\n  syncTape()\n  let memo=cache[idx]'],
 ['t=>db.rows[x.j*days.length+t],keys','t=>t>lastI?keys.map(k=>x[k]):db.rows[x.j*(lastI+1)+t],keys'],
 ['const rank5=db.ranks[g.j][idx],p=db.ranks[g.j][idx-3]','const rank5=intr()?x.rank5:db.ranks[g.j][idx],p=db.ranks[g.j][idx-3]'],
 ['const ds=x.n&&three.every','const ds=intr()?x.ds:x.n&&three.every'],
 ['const dp=x.n&&previous.n?','const dp=intr()?x.dp:x.n&&previous.n?'],
 ['const major=now()?avgMajor(g):null','const major=intr()?x.major:now()?avgMajor(g):null'],
 ['mgap:major==null||!x.ok?null:major-x.lead,diff:x.ok?x.core-x.lead:null','mgap:major==null||x.lead==null||!x.ok?null:major-x.lead,diff:x.ok&&x.core!=null&&x.lead!=null?x.core-x.lead:null'],
 ['(livePane()?x.five[4]:x.five[3])!=null&&(livePane()?x.five[4]:x.five[3])<=0','x.five[3]!=null&&x.five[3]<=0'],
 ['(livePane()?x.five[4]:x.five[3])!=null&&(livePane()?x.five[4]:x.five[3])>=0','x.five[3]!=null&&x.five[3]>=0'],
 ['if(i<start||i>lastI)return {}','if(i<start||i>lastI+Number(!!intr()))return {}'],
 ['if(!db.rows[k*days.length+i][0])','if(!(i>lastI?intr().groups[k].n:db.rows[k*(lastI+1)+i][0]))'],
 ['let ids3=db.roles[x.j][idx]','let ids3=db.roles[x.j][Math.min(idx,lastI)]'],
 ['function stockRow(id,lists){','function stockRow(id,lists){\n  if(intr())return {...intr().values[id],flags:""}'],
 ['const realtime=intr()&&(!event||Object.hasOwn(intr().lists,state.bucket))','const realtime=!!intr()'],
 ['function study(ids,from,to,getSeries,valid,relative,limits){','function study(ids,from,to,getSeries,valid,relative,limits,spot){'],
 ['if(!present||!valid(id,t)||!(prev>0)||!(b[2]>0)){','const active=t===to&&spot\n    if(active?!Number.isFinite(spot(id)):(!present||!valid(id,t)||!(prev>0)||!(b[2]>0))){'],
 ['let v=(b[2]/prev-1)*100\n    changes','let v=active?spot(id):(b[2]/prev-1)*100\n    changes'],
 ['else post*=b[2]/prev','else post*=active?1+v/100:b[2]/prev'],
 ['t=>groupReturn.get(t),limits)','t=>groupReturn.get(t),limits,intr()?id=>intr().values[id].r:null)'],
 ['function ecBar(id,i){','function ecBar(id,i){\n if(i>lastI)return intr()?.values[id]?.r??null'],
 ['db.roles[j][i].slice(0,db.roles[j][i].length/3)','db.roles[j][Math.min(i,lastI)].slice(0,db.roles[j][Math.min(i,lastI)].length/3)'],
 ['m.cap=x.core==null?null:x.core+db.market[i]','m.cap=x.core==null?null:x.core+(i>lastI?intr().market.mean:db.market[i])'],
 ['let q=qOf(a.id),bars=q.a\n   // A trade',`let q=qOf(a.id),bars=q.a
   if(intr()){
    const p=mdFeed.provisional(q),v=intr().values[a.id]
    if(p&&v.amt>0){a.ret[idx]=v.r;a.cash[idx]=v.amt;a.low[idx]=p.row[4];a.high[idx]=p.row[3]}
   }
   // A trade`],
 ['idx:lastI,days,valid:(id,i=lastI)','idx:lastI,days:days.slice(0,lastI+1),valid:(id,i=lastI)'],
 ["if(view!==1||deskMode==='legacy')return\n\n  if(!(cycle()", "if(view!==1||deskMode==='legacy')return\n  syncTape()\n  if(!(cycle()"],
 ["$('asof').textContent=ds().replaceAll('-','.')+' 收盘'", "$('asof').textContent=intr()?mdFeed.caption():ds().replaceAll('-','.')+' 收盘'"],
 ["function moveTo(i,keep=false){\n  mdFeed.suspend()", "function moveTo(i,keep=false){\n  if(i===lastI+1&&intr())return\n  mdFeed.suspend();syncTape()"],
 ['aria-label="收盘交易日" title="回看正式收盘"','aria-label="交易日" title="按交易日查看"'],
 ["p.d+(intr()&&i===idx?' 收盘':'')","p.d+(intr()&&i===idx?' 盘中':'')"],
 ['a=intr().market,l=intr().lists','a=intr().market,l=intr().lists,d=days[lastI]'],
 ['日${intr()?"收盘":""}</small>','日${intr()?"含盘中":""}</small>'],
 ['热度、近5日按收盘　·　差值对比上次收盘','热度含盘中估算　·　份额差对比昨收'],
 ["m('等权涨跌','',pc0(a.mean)", "m('等权涨跌','mean',pc0(a.mean)"],
 ["m('成交额 / 亿','',num(a.amt", "m('成交额 / 亿','amt',num(a.amt"],
 ["m('涨停 · 估','',a.up", "m('涨停 · 估','up',a.up"],
 ["m('跌停 · 估','',a.dn", "m('跌停 · 估','dn',a.dn"],
 ["m('连板 · 估','',a.many", "m('连板 · 估','many',a.many"],
 ["m('炸板率 · 估','',pctv(a.br)", "m('炸板率 · 估','br',pctv(a.br)"],
 ["m('昨板溢价','',pc0(a.prem)", "m('昨板溢价','prem',pc0(a.prem)"],
 ["m('昨板晋级 · 估','',pctv(a.grad)", "m('昨板晋级 · 估','grad',pctv(a.grad)"],
 ['let r=db.rows[j*days.length+i],obj=', 'let r=db.rows[j*(lastI+1)+i],obj='],
 ['const a=db.rows[g.j*days.length+t];', 'const a=db.rows[g.j*(lastI+1)+t];'],
 ['const t=days.findLastIndex(v=>v.d<=d);','const t=days.findLastIndex((v,i)=>i<=lastI&&v.d<=d);'],
 ['let i=days.findIndex(v=>v.d===date)\n  if(i<start)throw', 'let i=days.findIndex(v=>v.d===date)\n  if(i>lastI){i=lastI;date=days[i].d}\n  if(i<start)throw']

 ,['return {item:a,quotes,groups,market,lists,values}',`// Same trailing-five function as research/rankseries.cjs. Four finished
  // sessions plus this quote, no mutation of the archived rankings.
  const hot={}
  for(const [tier,kind] of [[1,'b'],[2,'t']]){
   const names=tapeDB.classes[tier],agg={},ids=new Map(rawGroups.filter(g=>g.k===kind).map(g=>[g.name,g.j]))
   for(const [i,name] of names.entries()){
    const v=groups[ids.get(name)]
    if(!v)continue
    agg['2_'+i]=[null,...tapeDB.agg[tier+'_'+i].slice(-4),[v.n,null,v.up,v.dn,v.ret==null?null:+v.ret.toFixed(3),null,v.ht]]
   }
   hot[kind]=rankRecentThemes({classes:[[],[],names],agg},5)
   for(const [name,id] of ids)groups[id].rank5=hot[kind].get(name)?.rank??null
  }
  return {item:a,quotes,groups,market,lists,values,hot}`],
 ['const ranked=recentThemeCache??=rankRecentThemes(tapeDB)','const ranked=mdFeed.data?.hot.t??(recentThemeCache??=rankRecentThemes(tapeDB))'],
 ["sessions[lastSession].d+' 收盘 · 近5日市场强度 '","(mdFeed.data?mdFeed.caption():sessions[lastSession].d+' 收盘')+' · 近5日市场强度 '"],
 ["rank5:['热度','最近 5 个收盘交易日的排名']","rank5:['热度','近 5 日排名含盘中估算']"],
 ['rank5:db.ranks[x.j][i]','rank5:i>lastI?intr().groups[x.j].rank5:db.ranks[x.j][i]'],
 ["ds().slice(5)+' 收盘</small>'","ds().slice(5)+' '+mdFeed.stamp().slot+' 盘中</small>'"],
 ["['昨板收盘 %',d=>d.prem","[intr()?'昨板溢价 %':'昨板收盘 %',d=>d.prem"],
 ['首日收盘至所选日收盘，不含首日','首日收盘至所选时点，不含首日'],
 ['首日前收至所选日收盘','首日前收至所选时点'],
 ['function ecAdmin(sort,msg,capt,stock=false){',`function ecAdmin(sort,msg,capt,stock=false){
 if(intr()){if(msg==='收盘%'){msg='涨跌%';capt='相对前收，含最新快照'}if(msg==='收跌'){msg='下跌';capt='低于前收'}}`],
 ["const name=k==='cap'?'容量':k==='all'","const name=intr()&&k==='yBad'?'下跌':intr()&&k==='yFlat'?'持平':intr()&&k==='yGreen'?'未晋级上涨':k==='cap'?'容量':k==='all'"],
 ['"收盘统计 · "+RD.selected()', '(RD.selected()>day?"盘中统计 · ":"收盘统计 · ")+RD.selected()'],
 ['function guide(){\n  return `<div class="rguide">','function guide(){\n  if(intr())return `<div class="rguide">${esc(mdFeed.detail())} 近 5 日热度用四次正式收盘与盘中估计。容量和前排按最近收盘名单，超额按本次报价。成交额为盘中累计，历史估算。份额差比上次收盘，倍数比前 20 日。空白为缺项。</div>`\n  return `<div class="rguide">'],
 ['cur:q.hiNow??null,pos,band:best','cur:(intr()&&typeof stockNow==="function"?stockNow(q).peak:q.hiNow)??null,pos,band:best'],
 ["'原热图 '+I('arr',14)","'收盘原热图 '+I('arr',14)"],
 ['<h1>行情明细</h1><div class="mkDate">','<h1>收盘明细</h1>${mdFeed.data?mBtn("liveHeat","","盘中热图","border"):""}<div class="mkDate">'],
 ["if(!macroActive){$('asof').textContent=caption();$('asof').title=detail()}","if(!macroActive&&!(view===1&&deskMode==='legacy')){$('asof').textContent=caption();$('asof').title=detail()}"],
 ["case 'profile':return detailStock(n,+d.at)", "case 'liveHeat':deskMode='market';RD.mode('cycle');return\n case 'profile':return detailStock(n,+d.at)"],
 ["'进入日 K 工作区 '","'日 K 弹窗 '"],
 ["' · 进入最新日 K'","' · 打开日 K'"],
 ["'蓝色名称可看最新日 K'","'蓝色名称可看日 K'"],
 ["'日 K 将打开截至 '+day+' 的完整走势。'", "'日 K 将打开截至 '+r.d+' 的走势。'"],
 ["mBtn('scan',id,'看最新日 K','accent')",`mBtn('scan',id,'看日 K','accent',false,'data-at="'+idx+'"')`],
 ["closePop();return openFromMarket(k)","closePop();return RD.legacyStock(k,+d.at)"],
 ["case 'scan':closePop();return openFromMarket(tapeDB.codes[n][0])","case 'scan':closePop();return RD.legacyStock(tapeDB.codes[n][0],+d.at)"],
 ["case 'coreDesk':closePop();return openFromMarket('',v,true)","case 'coreDesk':closePop();return RD.legacyGroup(v,true)"],
 ["case 'enterGroup':closePop();return openFromMarket('',v)","case 'enterGroup':closePop();return RD.legacyGroup(v,false)"],
 ["mBtn('enterGroup',v,'扫票 '+av","mBtn('enterGroup',v,'成分 '+av"],
 [` function workspace(n){
  if(!now()){
   state.sel=n;selectedMember=n;state.chartEnd=0
   document.querySelectorAll('[data-member]').forEach(r=>r.classList.toggle('rselmem',+r.dataset.member===n))
   return drawStock()
  }
  let q=qOf(n),g=st().id==null?null:groups[st().id],tier=state.kind==='b'?1:2,j=g?tapeDB.classes[tier].indexOf(g.name):-1
  state.sel=null;selectedMember=n
  focusPoint=activeOrigin()
  return openFromMarket(q.k,state.bucket||j<0?'':tier+'_'+j,false)
 }`,` let legacyContext=null
 function legacyGroup(v,core){
  const [tier,j]=grpId(v),g=groups.find(x=>x.k===(tier===1?'b':'t')&&x.name===mtier(tier,j))
  if(!g)return
  deskMode='market';syncTape();changeKind(g.k);select(g.j,true);state.panel5='members';state.role=core?'major':'all';paint()
 }
 function legacyStock(code,at){
  setup();pause()
  if(legacyContext)return
  const id=db.codes.indexOf(code),i=days.findIndex(d=>d.d===sessions[Number.isInteger(at)?at:ms.i]?.d)
  if(id<0||i<start||i>lastI)return
  legacyContext={idx,hits,selectedMember}
  idx=i
  const ids=new Map(db.codes.map((c,id)=>[c,id]))
  hits=[...new Set(Array.from(document.querySelectorAll('[data-m="stock"]'),b=>ids.get(tapeDB.codes[+b.dataset.v]?.[0])).filter(n=>n!=null))].map(id=>({id}))
  if(!hits.some(x=>x.id===id))hits=[{id}]
  $('pool').insertAdjacentHTML('beforeend','<section id="rdesk" style="display:contents"><div id="rkHost"></div></section>')
  workspace(id)
 }
 function workspace(n){
  state.sel=n;selectedMember=n;state.chartEnd=0
  document.querySelectorAll('[data-member]').forEach(r=>r.classList.toggle('rselmem',+r.dataset.member===n))
  return drawStock()
 }`],
 ['return {intraday,refreshIntra,macroRows,','return {intraday,refreshIntra,legacyStock,legacyGroup,macroRows,'],
 ["selectedMember=state.sel;state.sel=null;$('rkHost').replaceChildren()",`if(legacyContext){
     ;({idx,hits,selectedMember}=legacyContext);legacyContext=null;state.sel=null;$('rdesk').remove();return
    }
    selectedMember=state.sel;state.sel=null;$('rkHost').replaceChildren()`],
 ["if(Math.floor(pos/50)!==state.page){state.page=Math.floor(pos/50);paint(false)}else drawStock()",`if(!legacyContext&&state.panel5==='waves'&&state.w5&&state.w5.pg!==Math.floor(pos/50)){state.w5.pg=Math.floor(pos/50);paint()}
     else if(!legacyContext&&state.panel5!=='waves'&&Math.floor(pos/50)!==state.page){state.page=Math.floor(pos/50);paint()}else drawStock()`],
 [`   case 'native':{
    if(!now()||state.sel==null)return
    let q=qOf(state.sel),x=s.id==null?null:groups[s.id],tier=state.kind==='b'?1:2,id=x?tapeDB.classes[tier].indexOf(x.name):-1
    state.sel=null
    return openFromMarket(q.k,state.bucket||id<0?'':tier+'_'+id,false)}`,''],
 ["${now()?bt('native','','完整日 K 与工具 '+I('arr',14),true):''}",''],
 ["${now()?starbtn(q):''}", "${now()&&!legacyContext?star5(id):''}"],
 ["bt('neighbor',1,'下一只',false,x>=hits.length-1?", "bt('neighbor',1,'下一只',false,x<0||x>=hits.length-1?"],
 ["let pos=hits.findIndex(h=>h.id===state.sel)+n,next=hits[pos]", "let z=hits.findIndex(h=>h.id===state.sel),pos=z+n,next=z<0?null:hits[pos]"]
]

;
const moneyEdits=[
 ["const mdFeed=(()=>{", "// Amounts are a date-keyed view. Never replace raw K slot 5 (lots).\nconst turnover=(()=>{\n const books=new Map(), jobs=new Map(), retry=new Map(), wait=new Map()\n let active=0\n function amount(q,row){\n  const d=D[row[0]]\n  if(q.live&&d===day&&q.amtNow>0)return q.amtNow\n  const a=books.get(q.k)?.get(d)\n  if(!a||!(row[5]>0))return null\n  const [v,w]=a\n  return Math.abs(v-row[5])<=Math.max(1,v*.0005)?w/10000:null\n }\n function fmt(x){\n  return !Number.isFinite(x)?'—':x>=1?x.toFixed(2)+'亿':(x*10000).toFixed(x<.001?2:0)+'万'\n }\n const temp=t=>Number.isFinite(t.raw.source_amount_raw)?t.raw.source_amount_raw/10000:null\n function fill(){\n  while(active<3&&wait.size){\n   const k=wait.keys().next().value,job=wait.get(k)\n   wait.delete(k)\n   if(!job.some(r=>r.canvas.isConnected))continue\n   active++;jobs.set(k,job)\n   fetch('/api/md/amounts/'+day+'/'+k,{credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(13500)})\n    .then(r=>{if(!r.ok)throw Error();return r.json()}).then(b=>{\n     if(b.k!==k||b.end!==day||!b.rows.length)throw Error()\n     books.set(k,new Map(b.rows.map(([d,v,w])=>[d,[v,w]])))\n     if(books.size>160)books.delete(books.keys().next().value)\n     retry.delete(k)\n    }).catch(()=>retry.set(k,Date.now()+30000)).finally(()=>{\n     active--;jobs.delete(k);fill()\n     for(const r of job)if(r.canvas.isConnected&&r.canvas.dataset.amountKey===k)r.redraw()\n    })\n  }\n }\n function need(q,canvas,redraw){\n  const k=q.k\n  canvas.dataset.amountKey=k\n  const done=books.has(k),fail=retry.get(k)>Date.now()\n  canvas.dataset.amountStatus=done?'ready':fail?'missing':'loading'\n  if(done||fail)return\n  let list=jobs.get(k)||wait.get(k)\n  if(!list)wait.set(k,list=[])\n  const old=list.find(x=>x.canvas===canvas)\n  if(old)old.redraw=redraw;else list.push({canvas,redraw})\n  fill()\n }\n return {amount,fmt,temp,need}\n})()\nconst displayMinute=(q)=>showMinute({key:q.k,name:q.n,date:mdFeed.stamp()?.date||day,cutoff:mdFeed.stamp()?.slot})\nfunction minuteButton(q){\n return (mdFeed.data?mdFeed.provisional(q):q.live)?'<button type=\"button\" data-minute=\"'+q.k+'\">分时</button>':''\n}\ndocument.addEventListener('click',e=>{\n const btn=e.target.closest?.('[data-minute],[data-md-curve]')\n if(!btn)return\n e.stopImmediatePropagation()\n if(btn.hasAttribute('data-minute')){\n  const q=by.get(btn.dataset.minute)\n  if(q)displayMinute(q)\n }else if(mdFeed.data){\n  const g=Number(btn.dataset.mdCurve)\n  showMinute({name:btn.dataset.caption,date:mdFeed.stamp().date,cutoff:mdFeed.stamp().slot,points:mdFeed.curve(g),unit:'亿'})\n }\n},true)\n\nasync function showMinute({key,name,date,cutoff,prev,points,unit}){\n const d=document.createElement('dialog'),abort=new AbortController()\n d.className='mdMinute';d.setAttribute('aria-label','分时走势')\n d.innerHTML=`<style>\n dialog.mdMinute{width:min(820px,96vw);max-width:96vw;max-height:94dvh;padding:14px 18px 12px;color:var(--ink);background:var(--pal-bg-ffffff,var(--bg));border:1px solid var(--line);font:14px var(--font);font-variant-numeric:tabular-nums;overflow:auto;overscroll-behavior:contain}\n .mdMinute .mread[hidden]{display:none}.mdMinute .mhead,.mdMinute .mread{display:flex;gap:6px 14px;flex-wrap:wrap;align-items:center;position:static;height:auto;padding:0;margin:0;background:none;border:0}\n .mdMinute .mhead strong{font-size:17px}.mdMinute small,.mdMinute output{font-size:13px;color:var(--sub)}\n .mdMinute button{margin-left:auto;padding:0;width:32px;height:32px;border:0;font:23px/1 sans-serif;color:var(--sub);background:none;cursor:pointer}.mdMinute button:hover{background:var(--sky)}\n .mdMinute .mread{margin:8px 0;min-height:24px}.mdMinute .mread b{font-size:17px}\n .mdMinute .mplot{width:100%;height:clamp(210px,47dvh,405px);touch-action:none;color:var(--sub);display:grid;place-items:center;cursor:crosshair}\n .mdMinute svg{display:block;width:100%;height:100%;overflow:visible;pointer-events:none;font-size:12px;font-weight:400}\n @media(max-width:560px){dialog.mdMinute{padding:9px}.mdMinute .mhead,.mdMinute .mread{gap:5px 9px}.mdMinute .mhead strong{font-size:15px}.mdMinute .mread b{font-size:15px}.mdMinute small,.mdMinute output{font-size:12px}}\n </style><div class=\"mhead\"><strong></strong><small></small><button type=\"button\" aria-label=\"关闭\">×</button></div>\n <div class=\"mread\"><output></output><b></b><span></span><small></small></div><div class=\"mplot\" tabindex=\"0\" role=\"img\" aria-label=\"分时走势，左右键逐点查看\">读取分时…</div>`\n const el=s=>d.querySelector(s),plot=el('.mplot'),stamp=el('output'),price=el('b'),change=el('.mread span'),cash=el('.mread small')\n el('strong').textContent=(name||key||'')+(points==null?' · 分时':' · 分时快照')\n el('.mhead small').textContent=date||''\n el('button').onclick=()=>d.close()\n d.onclick=e=>e.stopPropagation()\n d.onkeydown=e=>e.stopPropagation()\n document.body.append(d);d.showModal()\n let obs,timer=setTimeout(()=>abort.abort(),12500)\n d.onclose=()=>{clearTimeout(timer);abort.abort();obs?.disconnect();d.remove()}\n try{\n  if(points==null){\n   if(!key||!date)throw Error()\n   const res=await fetch('/api/md/minute/'+encodeURIComponent(key),{credentials:'same-origin',redirect:'error',cache:'no-store',signal:abort.signal})\n   if(!res.ok)throw Error()\n   const data=await res.json()\n   if(data.date!==date)throw Error()\n   points=data.points;prev=data.prev??prev\n   if(!Number.isFinite(prev)||prev<=0)throw Error()\n  }else points=await points\n  clearTimeout(timer)\n  if(!d.open)return\n  const pct=prev==null,hk=/^hk/i.test(key||''),noon=hk?720:690,finish=hk?960:900\n  const clock=t=>typeof t==='string'&&/^(?:[01]\\d|2[0-3]):[0-5]\\d$/.test(t)?+t.slice(0,2)*60+ +t.slice(3):NaN\n  const stop=cutoff==null?finish:clock(cutoff)\n  if(!(pct||Number.isFinite(prev)&&prev>0)||!Array.isArray(points)||!Number.isFinite(stop))throw Error()\n  const map=new Map()\n  for(const row of points){\n   if(!Array.isArray(row))continue\n   const [t,p,a]=row,m=clock(t)\n   if(!Number.isFinite(m)||m<570||m>stop||m>finish||m>noon&&m<780||!Number.isFinite(p)||!pct&&p<=0)continue\n   map.set(m,{m,t,p,r:pct?p:(p/prev-1)*100,a:Number.isFinite(a)&&a>=0?a:null})\n  }\n  const rows=[...map.values()].sort((a,b)=>a.m-b.m)\n  if(!rows.length)throw Error()\n  const dx=m=>m-570-(m>=780?779-noon:0)\n  const fmt=n=>(n>0?'+':'')+n.toFixed(2)+'%',money=a=>{const n=unit==='亿'?a*1e8:a;return n>=1e8?(n/1e8).toFixed(2)+' 亿':n>=1e4?(n/1e4).toFixed(1)+' 万':n.toFixed(0)+' 元'}\n  const decimals=pct?2:prev<1?4:prev<10?3:2\n  const limit=Math.max(.01,...rows.map(v=>Math.abs(v.r)))*1.07\n  const tone=r=>r>0?'var(--up)':r<0?'var(--down)':'var(--sub)'\n  let index=rows.length-1,pick\n  const render=()=>{\n   const W=plot.clientWidth,H=plot.clientHeight,L=pct?8:Math.min(79,String(Math.round(prev)).length*8+decimals*8+10),R=W-58,T=12,B=H-30\n   if(W<120||H<100)return\n   const X=m=>L+(R-L)*dx(m)/dx(finish),Y=r=>(B+T)/2-r*(B-T)/(2*limit)\n   const line=(x,y,u,v,c)=>`<path d=\"M${x} ${y}L${u} ${v}\" stroke=\"${c||'var(--line)'}\" stroke-width=\"1\" fill=\"none\"/>`\n   const label=(x,y,s,anchor,c)=>`<text x=\"${x}\" y=\"${y}\" text-anchor=\"${anchor}\" fill=\"${c||'var(--sub)'}\" style=\"paint-order:stroke;stroke:var(--pal-bg-ffffff,var(--bg));stroke-width:3px\">${s}</text>`\n   let grid='',axis='',path=''\n   for(const r of [limit,limit/2,0,-limit/2,-limit]){\n    grid+=line(L,Y(r),R,Y(r),r?'':'var(--sub)')\n    axis+=label(W-1,Y(r)+4,fmt(r),'end',tone(r))\n    if(!pct)axis+=label(1,Y(r)+4,(prev*(1+r/100)).toFixed(decimals),'start')\n   }\n   for(const [m,t] of [[570,'09:30'],[noon,hk?'12:00 / 13:00':'11:30 / 13:00'],[finish,hk?'16:00':'15:00']]){\n    grid+=line(X(m),T,X(m),B)\n    axis+=label(m===570?Math.max(L,20):X(m),H-5,t,'middle')\n   }\n   rows.forEach(({m,r},i)=>{path+=(i?'L':'M')+X(m)+' '+Y(r)})\n   plot.innerHTML=`<svg viewBox=\"0 0 ${W} ${H}\" aria-hidden=\"true\">${grid}<path d=\"${path}\" stroke=\"var(--blue)\" stroke-width=\"1.8\" stroke-linejoin=\"round\" fill=\"none\"/>${rows.length<=32?rows.map(v=>'<circle cx=\"'+X(v.m)+'\" cy=\"'+Y(v.r)+'\" r=\"2.4\" fill=\"var(--blue)\"/>').join(''):''}${axis}<g class=\"mcur\"></g></svg>`\n   pick=i=>{\n    index=Math.max(0,Math.min(rows.length-1,i))\n    const v=rows[index],x=X(v.m),y=Y(v.r)\n    stamp.textContent=v.t;price.textContent=pct?fmt(v.r):v.p.toFixed(decimals)\n    price.style.color=change.style.color=tone(v.r)\n    change.textContent=pct?'':fmt(v.r)\n    cash.textContent=v.a==null?'':'累计成交额 '+money(v.a)\n    el('.mcur').innerHTML=`<path d=\"M${x} ${T} V${B}\" stroke=\"var(--blue)\" stroke-dasharray=\"3 3\"/><circle cx=\"${x}\" cy=\"${y}\" r=\"4\" fill=\"var(--blue)\"/>`\n   }\n   pick(index)\n   plot.onpointerdown=plot.onpointermove=e=>{\n    const x=e.clientX-plot.getBoundingClientRect().left\n    let k=0\n    for(let j=1;j<rows.length;j++)if(Math.abs(X(rows[j].m)-x)<=Math.abs(X(rows[k].m)-x))k=j\n    if(k!==index)pick(k)\n   }\n  }\n  plot.onpointerleave=e=>{if(e.pointerType==='mouse')pick?.(rows.length-1)}\n  d.onkeydown=e=>{\n   e.stopPropagation()\n   if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();pick?.(index+(e.key==='ArrowLeft'?-1:1))}\n  }\n  render();obs=new ResizeObserver(render);obs.observe(plot)\n }catch{\n  clearTimeout(timer)\n  if(d.open){el('.mread').hidden=true;plot.textContent='暂无该时段分时数据'}\n }\n}\n\nconst mdFeed=(()=>{"],
 ["async function frame(a){\n  if(remember.has(a.sha))return remember.get(a.sha)", " // Only requested when a market or sector curve is opened. Retain small projections only.\n const strips=new Map(),reading=new Map()\n async function strip(a){\n  if(strips.has(a.sha))return strips.get(a.sha)\n  if(reading.has(a.sha))return reading.get(a.sha)\n  const task=(async()=>{\n   const p=remember.get(a.sha)||await loadFrame(a)\n   const row=[[a.slot,p.market.mean,p.market.amt],...p.groups.map(g=>[a.slot,g.ret,g.money])]\n   strips.set(a.sha,row)\n   if(strips.size>24)strips.delete(strips.keys().next().value)\n   return row\n  })()\n  reading.set(a.sha,task)\n  try{return await task}finally{reading.delete(a.sha)}\n }\n async function curve(j){\n  const now=stamp()\n  if(!now)return []\n  const todo=items.filter(a=>a.date===now.date&&a.slot<=now.slot).sort((a,b)=>b.slot.localeCompare(a.slot)),points=[]\n  async function worker(){\n   while(todo.length){\n    const a=todo.shift()\n    try{const v=(await strip(a))[j+1];if(Number.isFinite(v?.[1]))points.push(v)}catch{}\n   }\n  }\n  await Promise.all([worker(),worker(),worker()])\n  return points.sort((a,b)=>a[0].localeCompare(b[0]))\n }\nasync function frame(a){\n  if(remember.has(a.sha))return remember.get(a.sha)\n  const v=await loadFrame(a)\n  remember.set(a.sha,v);if(remember.size>2)remember.delete(remember.keys().next().value)\n  return v\n }\n async function loadFrame(a){"],
 ["  const v=RD.intraday(data,a)\n  remember.set(a.sha,v);if(remember.size>2)remember.delete(remember.keys().next().value)\n  return v", "  return RD.intraday(data,a)"],
 ["return {start,show,stamp,mark,provisional,readK,", "return {start,show,stamp,curve,get fixed(){return !!chosen},get follows(){return follow},mark,provisional,readK,"],
 ["  // Tencent field 6 reports lots (cross-checked with Sina shares / 100).\n  const vol=Number.isFinite(r.source_volume_raw)&&r.source_volume_raw>=0?r.source_volume_raw:0", "  // Do not infer CNY turnover from field 6. STAR reports shares, other stocks lots.\n  const vol=Number.isFinite(r.source_volume_raw)&&r.source_volume_raw>=0?r.source_volume_raw/(q.k.startsWith('sh68')?100:1):0"],
 [" function readK(t){\n  const [_,o,c,h,l,v]=t.row\n  $('ohlc').innerHTML='<b>'+t.date+' 盘中</b>　开 <b>'+px(o)+'</b>　高 <b>'+px(h)+'</b>　低 <b>'+px(l)+'</b>　现 <b class=\"'+kls(t.pct)+'\">'+px(c)+'　'+pc(t.pct)+'</b>　量 '+v.toLocaleString('zh-CN')+' 手'\n  $('ohlc').title='当日未收盘；图形按正式日 K 价格基准衔接，收盘结构不改变'\n }", " function readK(t,target='ohlc',q=null,avg=false){\n  const [_,o,c,h,l]=t.row,el=$(target),raw=t.raw\n  if(!el)return\n  const tm=raw.source_time?.slice(11,16)||stamp()?.slot\n  el.innerHTML='<b>'+t.date+' '+esc(tm)+' 盘中</b>　开 <b>'+px(o)+'</b>　高 <b>'+px(h)+'</b>　低 <b>'+px(l)+'</b>　现 <b class=\"'+kls(t.pct)+'\">'+px(c)+'　'+pc(t.pct)+'</b>　成交额 '+turnover.fmt(turnover.temp(t))\n  if(avg&&q?.a?.length>=4)el.innerHTML+='　<span style=\"color:'+gold+'\">MA5 '+px(q.a.slice(-4).reduce((v,r)=>v+r[2],c)/5)+'</span>'\n  el.title='当日临时 K · 按昨收基准衔接 · 成交额为当日累计'\n }"],
 ["　量 '+v.toLocaleString('zh-CN')+' 手'", "　成交额 '+turnover.fmt(turnover.amount(q,a[i]))"],
 [" $(target).innerHTML=s\n}\nconst nameMark", " $(target).innerHTML=s;$(target).removeAttribute('title')\n}\nconst nameMark"],
 ["const t=!replay&&end===q.i&&a[end]?mdFeed.provisional(q):null", "const t=end===q.i&&a[end]?(replay?replay.temp:mdFeed.provisional(q)):null\n turnover.need(q,plot,mini?redrawGrid:replay?replay.repaint:draw)"],
 ["if(!replay){if(t)plot.dataset.mdProvisional=t.date;else delete plot.dataset.mdProvisional}", "if(t)plot.dataset.mdProvisional=t.date;else delete plot.dataset.mdProvisional"],
 ["vol=Math.max(1,...slice.map(r=>r[5]))", "money=slice.map(r=>r[0]==null?turnover.temp(t):turnover.amount(q,r)),vol=Math.max(0,...money.filter(Number.isFinite))"],
 ["Yv=z=>vb-(vb-V)*z/vol", "Yv=z=>vb-(vb-V)*z/(vol||1)"],
 [" ink('量 / 手',R+7,V+10,muted,12);ink(vol>=10000?(vol/10000).toFixed(1)+'万':vol,R+7,V+26,muted,12)", " const amountUnit=vol>=1?'亿':'万',topAmt=vol?(vol>=1?vol:vol*10000).toFixed(vol>=1&&vol<100?2:0):'—'\n ink('额 / '+amountUnit,R+4,V+10,muted,11);ink(topAmt,R+4,V+26,muted,11)\n if(!mini&&money.filter(Number.isFinite).length<slice.length){\n  const msg=plot.dataset.amountStatus==='loading'?'读取成交额…':plot.dataset.amountStatus==='missing'?'历史成交额暂缺':'部分成交额暂缺'\n  ink(msg,L+4,V-8,muted,11)\n }"],
 ["Yv(a[i][5])", "Yv(money[i-start])"],
 ["if(t){let r=t.row,x=X(end+1),v=Yv(r[5])", "if(t){let r=t.row,x=X(end+1),v=Yv(money.at(-1))"],
 ["  for(let i=Math.max(5,start);i<=end;i++)ln(X(i-1),Y(av(i-1)),X(i),Y(av(i)),canvasThemeColor('#aa7308','fg'),1.4)", "  for(let i=Math.max(5,start);i<=end;i++)ln(X(i-1),Y(av(i-1)),X(i),Y(av(i)),canvasThemeColor('#aa7308','fg'),1.4)\n  if(t&&end>=4)ln(X(end),Y(av(end)),X(end+1),Y(a.slice(end-3,end+1).reduce((s,r)=>s+r[2],t.row[2])/5),canvasThemeColor('#aa7308','fg'),1.4)"],
 ["  if(atTemp)mdFeed.readK(t);else readout(q,i,replay?'rQuote':'ohlc',optsChart.avg)", "  if(atTemp)mdFeed.readK(t,replay?'rQuote':'ohlc',q,optsChart.avg);else readout(q,i,replay?'rQuote':'ohlc',optsChart.avg)"],
 [" }else if(t)mdFeed.readK(t);else readout(q,end,replay?'rQuote':'ohlc',optsChart.avg)", " }else if(t)mdFeed.readK(t,replay?'rQuote':'ohlc',q,optsChart.avg);else readout(q,end,replay?'rQuote':'ohlc',optsChart.avg)"],
 ["const note=d.firstElementChild,a=q._last", "const note=d.firstElementChild,t=mdFeed.provisional(q),a=t?q._last.concat([t.row]):q._last"],
 ["readout(q,q.i,'kRecentRow',false)", "if(t)mdFeed.readK(t,'kRecentRow');else readout(q,q.i,'kRecentRow',false)"],
 ["m=Math.max(1,...a.map(r=>r[5]))", "money=a.map(r=>r[0]==null?turnover.temp(t):turnover.amount(q,r)),m=Math.max(.000001,...money)"],
 ["h=r[5]/m*(H-top-28)", "h=money[j]/m*(H-top-28)"],
 ["ink(D[a.at(-1)[0]],W-65", "ink(t?t.date:D[a.at(-1)[0]],W-65"],
 ["let compareFrames=[]", "let compareFrames=[],gridRefresh=0\nfunction redrawGrid(){if(!gridRefresh)gridRefresh=requestAnimationFrame(()=>{gridRefresh=0;if(inGrid())paintCards()})}"],
 ["  row.quote.innerHTML='<b>盘中</b><span>开 '+px(o)+'</span><span>高 '+px(h)+'</span><span>低 '+px(l)+'</span><span>现 <b class=\"'+kls(t.pct)+'\">'+px(c)+'</b></span>';return}", "  row.quote.innerHTML='<b>盘中</b><span>开 '+px(o)+'</span><span>高 '+px(h)+'</span><span>低 '+px(l)+'</span><span>现 <b class=\"'+kls(t.pct)+'\">'+px(c)+'</b></span><span>额 '+turnover.fmt(turnover.temp(t))+'</span>';return}"],
 [" row.quote.innerHTML=`<b><span class=\"priceYear\">${dt.slice(0,5)}</span>${dt.slice(5)}</b><span>开 ${px(r[1])}</span><span>高 ${px(r[3])}</span><span>低 ${px(r[4])}</span><span>收 <b class=\"${kls(ch)}\">${px(r[2])}</b></span>`", " row.quote.innerHTML=`<b><span class=\"priceYear\">${dt.slice(0,5)}</span>${dt.slice(5)}</b><span>开 ${px(r[1])}</span><span>高 ${px(r[3])}</span><span>低 ${px(r[4])}</span><span>收 <b class=\"${kls(ch)}\">${px(r[2])}</b></span><span>额 ${turnover.fmt(turnover.amount(q,r))}</span>`"],
 ["日 K 和成交量", "日 K 和成交额"],
 ["日 K 与成交量", "日 K 与成交额"],
 ["$('mode').innerHTML=periods.map", "$('mode').innerHTML=minuteButton(current)+periods.map"],
 ["let end=a.length-state.chartEnd,begin=Math.max(0,end-state.window),p=a.slice(begin,end)", "let end=a.length-state.chartEnd,begin=Math.max(0,end-state.window),p=a.slice(begin,end),temp=!state.chartEnd&&intr()?mdFeed.provisional(q):null"],
 ["class=\"rrow rkControls\">${[30,60,120,365,99999]", "class=\"rrow rkControls\">${now()&&!legacyContext?minuteButton(q):''}${[30,60,120,365,99999]"],
 ["${p.length} 根 · ${p.length?D[p[0][0]]+' 至 '+D[last(p)[0]]", "${p.length+Number(!!temp)} 根 · ${p.length?D[p[0][0]]+' 至 '+(temp?temp.date:D[last(p)[0]])"],
 ["const ctx={pointer:null,origin:activeOrigin()},slice={k:q.k,a,refs:[],b:[],w:[],i:a.length-1}", "const ctx={pointer:null,origin:activeOrigin(),temp},slice={k:q.k,a,refs:[],b:[],w:[],i:a.length-1,live:!!q.live&&D[a.at(-1)[0]]===day,amtNow:q.amtNow,prev:q.prev}"],
 ["c.dataset.begin=D[a[begin][0]];c.dataset.through=D[a[end-1][0]];c.dataset.count=p.length", "ctx.repaint=repaint;c.dataset.begin=D[a[begin][0]];c.dataset.through=temp?.date||D[a[end-1][0]];c.dataset.count=p.length+Number(!!temp)"],
 ["${now()?mdFeed.menu():''}${bt('move',-1", "${now()?mdFeed.menu():''}${intr()?'<button data-md-curve=\"-1\" data-caption=\"沪深等权 · 采样\">分时</button>':''}${bt('move',-1"],
 ["<div class=\"rchartHead\">${bt('rel5'", "<div class=\"rchartHead\">${intr()?'<button data-md-curve=\"'+x.j+'\" data-caption=\"'+esc(x.name)+' · 采样\">分时</button>':''}${bt('rel5'"]
];

;
const macroEdits=[
 ["const macroHost=document.getElementById", "// One read-only stream shared by the market ribbon and the macro watch.\nlet macroBook,macroQuotes=new Map(),pulsePending,pulseStamp=0,pulseClock=0\nconst localDate=()=>new Date(Date.now()+28800000).toISOString().slice(0,10)\nconst minuteKey=k=>/^HS/.test(k)?'hk'+k:/^\\d{6}$/.test(k)?(/^(399|159)/.test(k)?'sz':'sh')+k:null\nconst macroPoint=(k,d,live=true)=>{\n if(!live)return null\n const q=macroQuotes.get(k)\n if(!q||q.d>d||mdFeed.fixed&&Date.parse(q.at)>Date.parse(mdFeed.stamp()?.end))return null\n return q\n}\nfunction macroSeries(s,a,until,live){\n const q=macroPoint(s.k,until,live)\n if(!q||q.d<=(a.at(-1)?.[0]||''))return a\n const b=[q.d,q.o,q.h,q.l,q.c,100*(q.c/q.prev-1)]\n b.observed=q\n return a.concat([b])\n}\nasync function macroData(){\n if(!macroBook)macroBook=(async()=>{\n  const src=await provider.load(macroMeta.sha256)\n  if(typeof src!=='string'||src.length>32000000)throw Error('宏观数据无效')\n  const b=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(src))\n  if(Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('')!==macroMeta.sha256)throw Error('校验失败')\n  const m=JSON.parse(src)\n  if(m.schema!==1||m.asof!==macroCutoff)throw Error('版本不一致')\n  return m\n })().catch(e=>{macroBook=null;throw e})\n return macroBook\n}\nfunction pulseActive(){return macroAllowed&&!document.hidden&&(macroActive||view===1&&deskMode!=='legacy'&&RD.selected()>=day)}\nfunction getPulse(){\n if(pulsePending)return pulsePending\n if(!pulseActive()||Date.now()-pulseStamp<55000)return Promise.resolve()\n pulsePending=fetch('/api/md/index-pulse',{cache:'no-store',credentials:'same-origin',redirect:'error',signal:AbortSignal.timeout(13000)})\n .then(r=>{if(!r.ok)throw Error();return r.json()}).then(({rows})=>{\n  if(!Array.isArray(rows)||rows.length>100)throw Error()\n  for(const q of rows){\n   if(!Number.isFinite(Date.parse(q.at))||!(q.prev>0&&q.c>0)||!(q.l<=q.c&&q.c<=q.h)||!Number.isFinite(q.h)||!Number.isFinite(q.prev))continue\n   if((macroQuotes.get(q.k)?.at||'')<=q.at)macroQuotes.set(q.k,q)\n  }\n }).catch(()=>{}).finally(()=>{\n  pulsePending=null;pulseStamp=Date.now()\n  if(macroActive)macroReady?.then(i=>i.refresh()).catch(()=>{})\n  else fillIndices()\n  clearTimeout(pulseClock);pulseClock=setTimeout(getPulse,90000)\n })\n return pulsePending\n}\ndocument.addEventListener('visibilitychange',()=>{if(!document.hidden)getPulse()})\nconst headIndices=[['000001','上证'],['399001','深成'],['399006','创业板'],['000688','科创50'],['000300','沪深300'],['HSI','恒指'],['HSTECH','恒科']]\nfunction fillIndices(){\n const box=$('mdIndices')\n if(!box||!macroAllowed)return\n const at=RD.selected(),today=at>=day&&mdFeed.follows,cut=today?localDate():at\n const entries=headIndices.map(([k,label])=>{\n  const v=macroPoint(k,cut,at>day||today),chg=v?100*(v.c/v.prev-1):null\n  const quote=v?'<b class=\"'+kls(chg)+'\">'+v.c.toFixed(2)+'　'+pc(chg)+'</b>':''\n  return '<button data-index=\"'+k+'\" title=\"'+esc((v?v.d+' '+v.time+' 当地 · ':'')+'查看日 K')+'\">'+label+' '+quote+(v?' <small>'+esc(v.d===localDate()?v.time:v.d.slice(5))+'</small>':'')+'</button>'\n })\n box.innerHTML=entries.join('')\n}\nfunction indexRibbon(){\n if(!macroAllowed)return ''\n queueMicrotask(()=>{fillIndices();getPulse()})\n return '<div id=\"mdIndices\" style=\"display:flex;align-items:center;gap:5px;overflow:auto;white-space:nowrap;font-variant-numeric:tabular-nums;scrollbar-width:thin\"></div>'\n}\ndocument.addEventListener('click',async ev=>{\n const b=ev.target.closest?.('[data-index]')\n if(!b||!b.closest('#mdIndices'))return\n ev.stopImmediatePropagation()\n const at=RD.selected(),live=at>=day&&mdFeed.follows\n try{\n  const book=await macroData(),s=book.items.find(s=>s.k===b.dataset.index)\n  if(!s||!b.isConnected)return\n  const d=live?localDate():at\n  indexDialog(s,macroSeries(s,s.v.filter(r=>r[0]<=d),d,at>day||live),live||at>day)\n }catch{toast('指数日 K 暂不可用')}\n},true)\nfunction indexDialog(s,a,live,focus){\n const dlg=document.createElement('dialog')\n dlg.className='indexPop'\n dlg.setAttribute('aria-label',s.n+' · 行情')\n dlg.innerHTML=`<style>\n .indexPop{width:min(1120px,96vw);max-width:96vw;max-height:94dvh;padding:16px;border:1px solid var(--line);color:var(--ink);background:var(--pal-bg-ffffff,var(--bg));font:14px var(--font);font-variant-numeric:tabular-nums}\n .indexPop::backdrop{background:#0c23454f}\n .indexPop [data-top]{display:flex;align-items:center;gap:6px;flex-wrap:wrap}\n .indexPop [data-top] strong{font-size:17px;margin-right:auto}\n .indexPop button{padding:5px 9px;color:inherit;background:transparent;border:0;cursor:pointer}\n .indexPop button:hover,.indexPop button.on{color:var(--blue);background:var(--sky)}\n .indexPop [data-info]{min-height:30px;padding-top:8px;color:var(--sub);line-height:1.7}\n .indexPop canvas{display:block;width:100%;height:clamp(190px,56dvh,620px);touch-action:none}\n @media(max-width:490px){.indexPop{padding:10px 8px}.indexPop [data-top] strong{width:100%}.indexPop button{padding:5px}}\n </style><div data-top><strong></strong><button data-kind=\"min\">分时</button><button data-kind=\"daily\">日 K</button><button data-kind=\"line\">走势</button><button data-n=\"10\">10 日</button><button data-n=\"20\">20 日</button><button data-n=\"0\">全部</button><button aria-label=\"关闭\" data-x>✕</button></div><div data-info></div><canvas aria-label=\"指数走势\"></canvas>`\n const el=k=>dlg.querySelector(k),canvas=el('canvas'),out=el('[data-info]'),key=minuteKey(s.k),last=a.at(-1)\n el('strong').textContent=s.n+'  '+s.k\n el('[data-kind=min]').hidden=!key||!live||last?.[0]!==localDate()\n el('[data-kind=daily]').hidden=s.line\n let n=0,asLine=s.line,point=null\n function render(){\n  if(!dlg.open)return\n  if(!last){out.textContent='所选日期暂无数据';return}\n  for(const b of dlg.querySelectorAll('button'))b.classList.toggle('on',b.hasAttribute('data-n')?+b.dataset.n===n:b.dataset.kind===(asLine?'line':'daily'))\n  const rows=a.slice(-n),{W,H,ln,ink,candle,rect}=painter(canvas)\n  const hi=Math.max(...rows.map(b=>b[2]??b[4])),lo=Math.min(...rows.map(b=>b[3]??b[4])),gap=hi-lo||hi*.02\n  const dx=(W-82)/rows.length,X=i=>(i+.5)*dx+4,Y=v=>22+(hi-v)*(H-68)/gap\n  const at=point==null?rows.findIndex(b=>b[0]===focus):Math.min(rows.length-1,Math.max(0,Math.floor((point-4)/dx)))\n  const r=rows[at<0?rows.length-1:at],t=r.observed\n  out.textContent=[r[0],t?t.time+' 当地':'',...['开','高','低',t?'现':'收'].map((v,j)=>r[j+1]==null?'':v+' '+r[j+1].toFixed(s.p)),r[5]!=null?pc(r[5]):''].filter(Boolean).join('　')\n  for(let j=0;j<=4;j++){const p=hi-gap*j/4,y=Y(p);ln(1,y,W-76,y,grid);ink(p.toFixed(s.p),W-72,y)}\n  if(at>=0)ln(X(at),5,X(at),H-25,muted,1,[4,3])\n  rows.forEach((b,i)=>{\n   const x=X(i)\n   if(!asLine&&b[1]!=null&&b[2]!=null&&b[3]!=null)candle([0,b[1],b[4],b[2],b[3]],x,Y,dx)\n   else if(asLine&&i)ln(X(i-1),Y(rows[i-1][4]),x,Y(b[4]),navy,1.65)\n   else ln(x-3,Y(b[4]),x+3,Y(b[4]),navy,2)\n   if(b.observed)rect(x-2,Y(b[4])-2,4,4,navy)\n   if(i%Math.max(1,Math.ceil(65/dx))===0)ink(b[0].slice(5),Math.max(x,19),H-12,muted,12,'center')\n  })\n }\n dlg.onclick=e=>{\n  const b=e.target.closest('button')\n  if(e.target===dlg||b?.hasAttribute('data-x')){dlg.close();return}\n  if(!b)return\n  if(b.dataset.kind==='min'){showMinute({key,name:s.n,date:last[0],cutoff:mdFeed.fixed?mdFeed.stamp()?.slot:last.observed?.time});return}\n  if(b.dataset.n!=null)n=+b.dataset.n\n  else asLine=b.dataset.kind==='line'\n  point=null;render()\n }\n dlg.onkeydown=e=>e.stopPropagation()\n canvas.onpointermove=e=>{point=e.clientX-canvas.getBoundingClientRect().left;render()}\n canvas.onpointerleave=()=>{point=null;render()}\n const ro=new ResizeObserver(render)\n dlg.onclose=()=>{ro.disconnect();dlg.remove()}\n document.body.append(dlg);dlg.showModal();ro.observe(canvas);render()\n}\n\nconst macroHost=document.getElementById"],
 ["if(loaded||date||name)inst.open(date,name)", "if(loaded||date||name)inst.open(date,name)\n  getPulse()"],
 ["macroGeneration++;macroActive=false;queueMicrotask(mdFeed.resume);", "macroGeneration++;macroActive=false;queueMicrotask(()=>{mdFeed.resume();if(view===1&&RD.selected()>=day)RD.refreshIntra()});"],
 ["const {items,asof:latest,min}=db;", "const {items,min}=db;\nlet latest=db.asof;\nfunction refreshMacro(){\n if(!macroActive)return\n const h=until===latest,top=$('watch').scrollTop\n const d=[db.asof,...Array.from(macroQuotes.values(),q=>q.d),mdFeed.stamp()?.date||''].sort().at(-1)\n if(d>latest){latest=d;$('asof').max=d;if(h)until=d}\n if(!h)return\n memo='';header();sidebar();quote();lower();$('watch').scrollTop=top\n const stat=$('status').querySelector('.extra');if(stat)stat.textContent='　'+items.filter(q=>series(q.i).at(-1)?.observed).length+' 项更新 · 交易地时间'\n}\nfunction popIndex(i,at=''){\n const s=S(i),a=series(i),recent=until===latest&&(!at||at===until)\n indexDialog(s,at?a.filter(r=>r[0]<=at):a,recent,at)\n}"],
 ["barCache.set(i,s.v.slice(0,end));", "barCache.set(i,macroSeries(s,s.v.slice(0,end),until,until===latest));"],
 ["const at=ids.map(i=>series(i)),dates=at[0]", "const at=ids.map(i=>series(i).filter(b=>!b.observed)),dates=at[0]"],
 ["['price','收盘'],['move','涨跌']", "['price',until===latest?'最新':'收盘'],['move','涨跌']"],
 ["v?compact(v[0]):''}</small></div><div class=\"aTrend", "v?v.observed?v.observed.time:compact(v[0]):''}</small></div><div class=\"aTrend"],
 ["compact(v[0])+(isYield(id)?' 收益率':' 收盘')", "compact(v[0])+(v.observed?' '+v.observed.time+' 当地':isYield(id)?' 收益率':' 收盘')"],
 ["['低',low],['收',c]", "['低',low],[bars[0][j].observed?'现':'收',c]"],
 ["'同日收盘累计变动':candle?'日K':'收盘走势'", "'同日累计变动':candle?'日K':'价格走势'"],
 ["['收盘线','line']", "['走势','line']"],
 ["tag(icon('compare',14)+'选对照','pick'", "tag('放大','pop',id,false,'弹窗查看行情')+(v?.[0]===localDate()&&minuteKey(s.k)&&until===latest?tag('分时','minute',id):'')+tag(icon('compare',14)+'选对照','pick'"],
 ["case 'ticker':\n\n  setTicker(i);gdate='';view(true,!el.closest('#watch'));pane('chart');break;", "case 'ticker':case 'pop':popIndex(i);break;\n case 'dock':setTicker(i);gdate='';view(true,!el.closest('#watch'));pane('chart');break;\n case 'minute':showMinute({key:minuteKey(S(i).k),name:S(i).n,date:series(i).at(-1)?.[0],cutoff:mdFeed.fixed?mdFeed.stamp()?.slot:series(i).at(-1)?.observed?.time});break;"],
 ["${delta(r,s.i)}${spark(d)}</div>", "${delta(r,s.i)}<span data-a=\"dock\" data-v=\"${s.i}\" title=\"在主图对照\">${spark(d)}</span></div>"],
 ["let top=$('bottom').scrollTop;setTicker(+pair[0]);focus=pair[1];gdate=focus;view(false,true);$('bottom').scrollTop=top;break}", "popIndex(+pair[0],pair[1]);break}"],
 ["case 'chip':if(p){showEntry(p);setTicker(i,true);if(notes==='x'&&!p.x.includes(id))notes='r';view(false,true);pane('chart')}break;", "case 'chip':if(p)popIndex(i);break;"],
 ["case 'locate':{let ref=articleRef(p);if(ref){setTicker(ref.i,true);focus=ref.d;view(false,true);pane('chart')}break}", "case 'locate':{let ref=articleRef(p);if(ref)popIndex(ref.i,ref.d);break}"],
 ["return {\n open(d,name){", "return {\n refresh:refreshMacro,\n open(d,name){"],
 ["if(!d){if(name)view(true);else if(tab==='ash')lower()}", "if(!d){if(name)view(true);else if(tab==='ash')lower();refreshMacro()}"],
 ["macroGeneration)return;\n  if(loaded", "macroGeneration)return;\n  if(!loaded&&!date)inst.refresh();\n  if(loaded"],
 ["if(document.hidden||!follow||busy||macroActive)return", "if(document.hidden||!follow||busy)return"],
 ["if(document.hidden||!id&&(!follow||busy||macroActive))return", "if(document.hidden||!id&&(!follow||busy))return"],
 ["if(follow&&!busy&&!document.hidden&&!macroActive&&Date.now()-lastCheck>45000)", "if(follow&&!busy&&!document.hidden&&Date.now()-lastCheck>45000)"],
 ["function redraw(){\n  if(macroActive)return", "function redraw(){\n  if(macroActive){macroReady?.then(i=>i.refresh()).catch(()=>{});return}"],
 ["<section id=\"rdesk\">${command()}", "<section id=\"rdesk\">${command()}${indexRibbon()}"],
 ["const pack=api.rows(target,set);", "const pack=api.rows(target,set,until===latest&&target===until);"],
 ["沪深收盘　'+pack.date", "沪深'+(pack.slot?' '+pack.slot:'收盘')+'　'+pack.date"],
 ["function macroRows(d,names){\n setup();", "function macroRows(d,names,live=false){\n setup();\n if(live&&mdFeed.data&&mdFeed.stamp().date===d){\n  const wanted=new Set(names),rows=[];\n  for(const {j,name,k} of groups)if(wanted.has(name)&&macroFirst[name]?.[1]===k){\n   const {ret,x,pos,share,n}=mdFeed.data.groups[j]\n   rows.push({j,name,k,ret,x,pos,share,n})\n  }\n  return {date:d,slot:mdFeed.stamp().slot,rows}\n }"],
 ["const dest=macroDate?days.findIndex(v=>v.d===macroDate):lastI", "const dest=macroDate&&macroDate!==mdFeed.stamp()?.date?days.findIndex(v=>v.d===macroDate):lastI"],
 ["if(R6.hotStart&&macroDate&&days.findIndex", "if(R6.hotStart&&macroDate&&macroDate!==mdFeed.stamp()?.date&&days.findIndex"],
 ["if(macroDate){\n   s.q='';", "if(macroDate){\n   if(macroDate<=day&&mdFeed.data){mdFeed.suspend();syncTape()}\n   s.q='';"],
 ["if(!macroActive||e.target===macroHost||e.ctrlKey", "if(document.querySelector('dialog.mdMinute[open],dialog.indexPop[open]'))return;\n  if(!macroActive||e.target===macroHost||e.ctrlKey"]
];

;
const extraPatches=brief=>[watchEdits,stockLiveEdits,marketLiveEdits,moneyEdits,...(brief?[macroEdits]:[])];
const viewAdapter=brief=>gzipSync(JSON.stringify({first:firstEdits,intra:intraEdits,nav:navEdits,brief:brief?briefEdits:null,more:extraPatches(brief)}),{level:9});
const toolBytes=[viewAdapter(false),viewAdapter(true)];
const [plainAdapter,fullAdapter]=toolBytes.map(b=>({size:b.length,sha:sha(b)}));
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
  if(p[1]==='intraday'&&p.length===2&&admin){
   if(method==='PUT')return snapshotRoute(()=>putSnapshot(req,storeData()));
   if(method==='GET')return snapshotRoute(()=>snapshotIndex(storeData(),url.searchParams.get('date')));
   return resp({ok:false},405)
  }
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
   const {release,manifest,macro,previous,receipts,reuse,daily}=await json(req);if(!relOK(release)||!manifest||typeof manifest!=='object')return resp({ok:false},400);
   const names=Object.keys(manifest);if(names.length<4||names.length>160||!names.includes('index.html')||!names.includes('guide.html')||names.some(n=>!fileOK(n)||!Number.isSafeInteger(manifest[n]?.size)||manifest[n].size<1||manifest[n].size>2300000||!(/^[a-f0-9]{64}$/.test(manifest[n]?.sha))))return resp({ok:false},400);
   const s=storeData();
   const lazy=names.some(startupFile);
   if(lazy&&(!['brief-00.bin','hot-00.bin','snap-00.bin','recent-00.bin','groups-00.bin','k-000.bin','scan-00.bin'].every(n=>names.includes(n))||!relOK(previous)))return resp({ok:false},400);
   if(!admin&&(!lazy||macro?.readers!=='all'||!names.includes(MACRO)||release.slice(1,9)<previous.slice(1,9)))return resp({ok:false},400);
   const record=Object.fromEntries(names.map(n=>[n,{sha:manifest[n].sha,size:manifest[n].size}]));
   // Only Dot's existing full admin can request reuse and mark a disposable daily release.
   const incremental=reuse!==undefined||daily!==undefined;
   const inherited=new Set();
   if(incremental){
    if(!admin||daily!==true||!Array.isArray(reuse)||reuse.length>names.length||!relOK(previous)||!lazy||!receipts||
       reuse.some(n=>typeof n!=='string'||!names.includes(n))||new Set(reuse).size!==reuse.length)return resp({ok:false},400);
    if((await get(s,'current'))?.release!==previous)return resp({ok:false,reason:'changed'},409);
    const prior=await loadManifest(s,previous);if(!prior)return resp({ok:false},409);
    for(const n of reuse){
     const item=prior[n];if(!item||item.sha!==record[n].sha||item.size!==record[n].size)return resp({ok:false,reason:'reuse mismatch'},409);
     const ref=item.ref??previous;assetKey(previous,n,item);
     record[n].ref=ref;inherited.add(n);
    }
   }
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
    if(!receipts||typeof receipts!=='object'||Array.isArray(receipts)||Object.keys(receipts).length!==names.length-inherited.size||
       names.some(n=>inherited.has(n)?Object.hasOwn(receipts,n):!eq(receipts[n],receipt(c,release,n,record[n].sha,record[n].size))))return resp({ok:false,reason:'invalid receipts'},409);
   }else{
    // Legacy publisher. Verify every byte without assuming list() returns every page.
    for(const n of names){
     if(n==='index.html')continue;
     const chunk=await get(s,release+'/'+n,'arrayBuffer');
     if(!chunk||chunk.byteLength!==record[n].size||sha(Buffer.from(chunk))!==record[n].sha)return resp({ok:false,reason:'missing files'},409);
    }
   }
   const index=await readAsset(s,release,'index.html',record['index.html'],'arrayBuffer');if(!index||index.byteLength!==record['index.html'].size||sha(Buffer.from(index))!==record['index.html'].sha)return resp({ok:false},409);
   if(previous!==undefined&&(await get(s,'current'))?.release!==previous)return resp({ok:false,reason:'changed'},409);
   await s.setJSON(release+'/manifest',record);
    if(incremental)await s.setJSON(retentionKey(release),{schema:1,created:Date.now(),owned:names.filter(n=>!inherited.has(n)).map(n=>[n,record[n].size])});
    await s.setJSON('current',{release});return resp({ok:true,release,files:names.length});
  }
  if(p.length===2&&p[1]==='restore'&&method==='POST'){
   const {release,previous}=await json(req);
   if(!relOK(release)||!relOK(previous))return resp({ok:false},400);
   const s=storeData(),r=await loadManifest(s,release);
   if(!r?.['index.html'])return resp({ok:false},404);
   if(expiredDaily(await get(s,retentionKey(release))))return resp({ok:false,reason:'expired daily'},409);
    const buf=await readAsset(s,release,'index.html',r['index.html'],'arrayBuffer');
   if(!buf||sha(Buffer.from(buf))!==r['index.html'].sha||(await get(s,'current'))?.release!==previous)return resp({ok:false},409);
   await s.setJSON('current',{release});return resp({ok:true,release});
  }
  if(p.length===2&&p[1]==='status'&&method==='GET')return resp({ok:true,onDemand:1,reuseProtocol:1,current:await get(storeData(),'current')});
  if(p.length===2&&p[1]==='manifest'&&method==='GET'){
   if(!admin)return blank();
   const s=storeData(),cur=await get(s,'current'),rel=cur?.release;
   if(!relOK(rel))return resp({ok:false},409);
   const manifest=await loadManifest(s,rel);if(!manifest)return resp({ok:false},409);
   return resp({ok:true,release:rel,manifest:Object.fromEntries(Object.entries(manifest).map(([n,o])=>[n,{sha:o.sha,size:o.size}]))});
  }
  if(p.length===2&&p[1]==='prune-plan'&&method==='GET'){
   if(!admin)return blank();
   const s=storeData(),plan=await dailyPlan(s);if(!plan)return resp({ok:false},409);
   return resp({ok:true,...plan,proof:mac(c.secret,JSON.stringify(plan))});
  }
  if(p.length===2&&p[1]==='prune'&&method==='POST'){
   if(!admin)return blank();
   const {current,proof}=await json(req),s=storeData(),plan=await dailyPlan(s);
   if(!plan||current!==plan.current||!eq(proof,mac(c.secret,JSON.stringify(plan))))return resp({ok:false,reason:'plan changed'},409);
   // A plan only includes explicitly marked, expired daily versions. Never delete current or unmarked releases.
   for(const key of plan.keys){
    if((await get(s,'current'))?.release!==current)return resp({ok:false,reason:'changed'},409);
    await s.delete(key);
   }
   return resp({ok:true,deleted:plan.keys.length,bytes:plan.bytes});
  }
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
 if(method==='GET'&&p.length===2&&p[0]==='desk-tools'){
  const n=p[1]===fullAdapter.sha?1:p[1]===plainAdapter.sha?0:-1;
  if(n<0||n&&!await moduleReader(s,sess))return resp({ok:false},404);
  return resp(toolBytes[n],200,'application/octet-stream',{'Content-Length':String(toolBytes[n].length)});
 }
 if(method==='GET'&&p.length===3&&p[0]==='amounts'&&equityKey(p[2])){
  if(!/^20\d\d-\d\d-\d\d$/.test(p[1])||p[1]>qDate())return resp({ok:false},400);
  const res=await quoteRead('a/'+p[1]+'/'+p[2],3600000,()=>fetchAmounts(p[2],p[1]));
  return res?resp(res):resp({ok:false},503)
 }
 if(method==='GET'&&p.length===2&&p[0]==='minute'&&(equityKey(p[1])||indexKey(p[1]))){
  if(indexKey(p[1])&&!await moduleReader(s,sess))return blank();
  const res=await quoteRead('m/'+p[1],45000,()=>readMinutes(p[1]));
  return res?resp(res):resp({ok:false},503)
 }
 if(method==='GET'&&p.length===1&&p[0]==='index-pulse'){
  if(!await moduleReader(s,sess))return blank();
  const res=await quoteRead('pulse',75000,macroFetch);
  return res?.rows?.length?resp(res):resp({ok:false},503)
 }
 if(method==='GET'&&p.length===2&&p[0]==='first-band'&&relOK(p[1]))return firstResponse(s,p[1]);
 if(p[0]==='intraday')return snapshotRoute(()=>readSnapshot(s,p,url,method));
 if(p.length===1&&p[0]==='view'){
  const [page,values]=await Promise.all([loadViewData(s,url.searchParams.get("full")==="1"),loadSettings(sess,[...KEYS,...BOOKS])]);
  if(!page?.html)return resp('数据暂未就绪',503,'text/plain; charset=utf-8');
  const {html,rel,manifest}=page;
  return resp(method==='HEAD'?null:indexTransform(html,rel,sess,values,manifest,c),200,contentName('index.html'));
 }
 if(p.length===2&&p[0]==='program'&&relOK(p[1])){
  const manifest=await loadManifest(s,p[1]);
  if(!fastCompatible(manifest))return resp({ok:false},404);
  const data=await readAsset(s,p[1],'index.html',manifest['index.html'],'arrayBuffer'),meta=manifest['index.html'];
  if(!data||data.byteLength!==meta.size||sha(Buffer.from(data))!==meta.sha)return resp({ok:false},503);
  return resp(method==='HEAD'?null:data,200,'application/octet-stream',{'Content-Length':String(data.byteLength)});
 }
 if(p.length===1&&p[0]==='guide'){
  const cur=await get(s,'current');if(!relOK(cur?.release))return resp('数据暂未就绪',503,'text/plain; charset=utf-8');
  const manifest=await loadManifest(s,cur.release);if(!manifest?.['guide.html'])return resp({ok:false},404);
  const html=await readAsset(s,cur.release,'guide.html',manifest['guide.html'],'text');if(!html)return resp('数据暂未就绪',503,'text/plain; charset=utf-8');
  return resp(method==='HEAD'?null:html,200,contentName('guide.html'));
 }
 if(p.length===3&&p[0]==='assets'&&relOK(p[1])&&fileOK(p[2])&&p[2].endsWith('.bin')){
  const manifest=await loadManifest(s,p[1]);if(!manifest||!Object.hasOwn(manifest,p[2]))return resp({ok:false},404);
  if(p[2]===MACRO&&(!mayRead(manifest,sess.uid)||(await get(s,'current'))?.release!==p[1]))return resp({ok:false},404);
  const value=await readAsset(s,p[1],p[2],manifest[p[2]],'arrayBuffer');if(!value)return resp({ok:false},404);
  return resp(method==='HEAD'?null:value,200,contentName(p[2]),{'Content-Length':String(value.byteLength)});
 }
 return resp({ok:false},404)
}
export async function onRequest(ctx){try{const c=config(ctx);if(!c)return resp({ok:false},503);return await handle(ctx,c)}catch{return resp({ok:false},503)}}
export default onRequest;


