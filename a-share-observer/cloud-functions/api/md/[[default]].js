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
 ["let d=q.a.slice(-30),max=",
  "let d=q._last.slice(-30),max="],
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
const renderNav=(source,edits)=>{
 if(!edits||source.includes('/* md-nav-v1 */'))return source;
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
        const adapt=(source,edits)=>{
 if(!edits||source.includes('/* md-nav-v1 */'))return source;
 let next=source;
 for(const [from,to] of edits){
  const at=next.indexOf(from);
  if(at<0||next.indexOf(from,at+1)>=0)return source;
  next=next.slice(0,at)+to+next.slice(at+from.length);
 }
 return next;
};
        const source=adapt(edition?edition(scripts[0].textContent,cfg.brief):scripts[0].textContent,cfg.nav);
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
 const cfg=safe({release:rel,scope,key,files,template,nav:template?navEdits:null,brief:canRead&&template?briefEdits:null});
 const bootstrap='<script>'+privateBootstrap+'('+cfg+','+(canRead&&template?applyBrief:'null')+');document.currentScript?.remove();</script>';
 const meta=canRead?'<script>window.MD_MACRO_META='+safe(manifest[MACRO].access.meta)+';</script>':'';
 const scripts=storageScript(rel,sess,values)+meta+bootstrap;
 if(canRead&&!template)html=renderBrief(html,briefEdits);
 if(!template)html=renderNav(html,navEdits);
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

