// Run with node --test tests/entry.test.mjs. All data is ephemeral and local.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';

const path = process.env.MD_HANDLER || new URL('../cloud-functions/api/md/[[default]].js', import.meta.url);
const source = readFileSync(path, 'utf8');
const blobImport = /import\s*\{\s*getStore\s*\}\s*from\s*['"]@edgeone\/pages-blob['"];?/;
const hex = n => randomBytes(n).toString('hex');

// Only replace the storage import. Exercise the same Request/Response code as production.
const mock = `
const stores = new Map();
export const io = {get:0,list:0,set:0,delete:0};
export const keys=()=>[...stores.get('md-release-v1').keys()];
export function age(rel){const store=stores.get('md-release-v1'),k='daily-v1/'+rel;const v=JSON.parse(new TextDecoder().decode(store.get(k)));v.created=Date.now()-25*3600000;store.set(k,new TextEncoder().encode(JSON.stringify(v)).buffer);}
function getStore({name}) {
  if (!stores.has(name)) stores.set(name, new Map());
  const store = stores.get(name);
  return {
    async get(k, {type}) {
      io.get++;
      const data = store.get(k);
      if (data === undefined) return null;
      if (type === 'arrayBuffer') return data.slice(0);
      const text = new TextDecoder().decode(data);
      return type === 'text' ? text : JSON.parse(text);
    },
    async set(k, bytes) { io.set++;store.set(k, bytes.slice(0)); },
    async setJSON(k, data) { io.set++;store.set(k, new TextEncoder().encode(JSON.stringify(data)).buffer); },
    async delete(k){io.delete++;store.delete(k)},
    async list({prefix,paginate,cursor}) {
      io.list++;
      const rows=[...store.keys()].filter(k=>k.startsWith(prefix)).sort(), from=Number(cursor||0), end=from+2;
      return { blobs: rows.slice(from,end).map(key=>({key})), ...(paginate===false&&end<rows.length?{cursor:String(end)}:{}) };
    }
  };
}
`;

async function fixture() {
  assert.match(source, blobImport);
  const module = Buffer.from(source.replace(blobImport, mock)).toString('base64');
  const {onRequest,io,keys,age} = await import('data:text/javascript;base64,' + module + '#' + hex(6));
  const config = {admin: hex(32), secret: hex(32)};
  const publisher={authorization:'Bearer '+hex(32)};
  const env = {MD_CONFIG: JSON.stringify(config),MD_PUBLISH_TOKEN:publisher.authorization.slice(7)};
  const origin = 'https://example.invalid';
  const admin = {authorization: 'Bearer ' + config.admin};

  async function call(route, {headers, body, method} = {}) {
    const request = new Request(origin + '/api/md/' + route, {
      method: method || (body ? 'POST' : 'GET'),
      headers: {origin, ...headers},
      body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
    });
    return onRequest({request, env});
  }

  async function user(previous) {
    const body = {id: previous?.id, name: hex(8), code: hex(12)};
    const create = await call('admin/users', {headers: admin, body});
    assert.equal(create.status, 200);
    const {id} = await create.json();
    if (previous) assert.equal(id, previous.id);
    const login = await call('login', {body: {code: body.code}});
    assert.equal(login.status, 200);
    assert.equal((await login.json()).ok, true);
    noStore(login);
    const set = login.headers.get('set-cookie');
    for (const attr of ['Secure', 'HttpOnly', 'SameSite=Strict']) assert.ok(set.includes(attr));
    const headers = {cookie: set.split(';')[0]};
    async function post(route, body, session) {
      const html = await (await call('view',{headers})).text();
      const token = session ?? html.match(/window\.MD_SESSION\s*=\s*"([^"]+)"/)?.[1];
      assert.ok(token);
      return call(route,{method:'POST',headers:{...headers,'X-MD-Session':token},body});
    }
    return {id, post, head:route=>call(route,{method:'HEAD',headers}), get: route => call(route, {headers}), async save(value) {
      const html = await (await call('view', {headers})).text();
      const sid = html.match(/window\.MD_SESSION\s*=\s*"([^"]+)"/)?.[1];
      assert.ok(sid);
      const result = await call('prefs', {headers: {...headers, 'X-MD-Session': sid},
        body: {key: 'anniu.actions.20261224.v2', value}});
      assert.equal(result.status, 200);
    }};
  }

  const stage = async (release, name, content) => {
    const body=Buffer.from(content);
    const sha=createHash('sha256').update(body).digest('hex');
    const response=await call('admin/stage/'+release+'/'+name,
        {method:'PUT',headers:{...admin,'x-content-sha256':sha},body});
    const receipt=response.ok?(await response.clone().json()).receipt:undefined;
    return {response,record:{sha,size:body.length},receipt};
  };
  const activate = ({release, manifest, previous, macro, receipts,reuse,daily}) =>
    call('admin/activate', {headers:admin,body:{release,manifest,previous,macro,receipts,reuse,daily}});
  const restore = (release,previous) => call('admin/restore',{headers:admin,body:{release,previous}});
  const status = async () => (await call('admin/status',{headers:admin})).json();
  async function publish({previous, readers, pending=false, signed=!!previous, template, custom={}}={}) {
    const release = 'r20261225-' + hex(6);
    const manifest = {};
    const receipts = signed ? {} : undefined;
    const assets = previous ? Object.fromEntries([
      'brief-00.bin','hot-00.bin','snap-00.bin','groups-00.bin','recent-00.bin',
      'k-000.bin','k-001.bin','scan-00.bin'
    ].map(file=>[file,hex(20)])) : {'quotes-00.bin':hex(20),'cycle-00.bin':hex(20)};
    Object.assign(assets,custom);
    if (readers) assets['macro-00.bin']=hex(20);
    const files = {...assets, 'index.html': template||'<html><head><!--MD_SESSION--></head><body>table</body></html>',
      'guide.html': 'guide', 'quotes-01.bin': 'unlisted'};
    for (const [name, content] of Object.entries(files)) {
      const {response,record,receipt}=await stage(release,name,content);
      assert.equal(response.status,200);
      if(name==='quotes-01.bin')continue;
      manifest[name]=record;
      if(signed)receipts[name]=receipt;
    }
    const macro=readers?{readers, meta:{schema:1,sha256:hex(32),r5:hex(32),marks:{notes:[],symbols:[]}}}:undefined;
    const rc={release,manifest,assets,previous,macro,receipts};
    if(!pending)assert.equal((await activate(rc)).status,200);
    return rc;
  }
  return {user,publish,activate,stage,restore,status,call,io,publisher,admin,keys,age};
}

function noStore(response) {
  const policy = response.headers.get('cache-control');
  assert.match(policy, /\bprivate\b/i);
  assert.match(policy, /\bno-store\b/i);
}

test('concurrent views and refresh preserve separate user preferences', async () => {
  const {publish, user} = await fixture();
  const {release} = await publish();
  const a = await user(), b = await user();
  const first = hex(12), second = hex(12);
  await Promise.all([a.save(first), b.save(second)]);
  for (let i = 0; i < 2; i++) {
    const results = await Promise.all([a.get('view'), b.get('view')]);
    for (const [index, response] of results.entries()) {
      assert.equal(response.status, 200);
      noStore(response);
      const html = await response.text();
      assert.ok(html.includes(release));
      assert.ok(html.includes(index === 0 ? first : second));
      assert.ok(!html.includes(index === 0 ? second : first));
    }
  }
});

test('same-day releases use separate manifests and return the correct bytes', async () => {
  const {publish, user} = await fixture();
  const a = await user();
  const one = await publish();
  assert.ok((await (await a.get('view')).text()).includes(one.release));
  const two = await publish();
  assert.ok((await (await a.get('view')).text()).includes(two.release));
  for (const {release, assets} of [two, one]) {
    const prefix = 'assets/' + release + '/';
    await Promise.all(Object.entries(assets).map(async ([name, value]) => {
      const response = await a.get(prefix + name);
      assert.equal(response.status, 200);
      noStore(response);
      assert.equal(await response.text(), value);
    }));
    assert.equal((await a.get(prefix + 'quotes-01.bin')).status, 404);
  }
});

test('rotating a login invalidates the previous session and preserves preferences', async () => {
  const {publish, user} = await fixture();
  const {release} = await publish();
  const old = await user(), saved = hex(12);
  await old.save(saved);
  const next = await user(old);
  assert.equal((await old.get('view')).status, 303);
  assert.equal((await old.get('assets/' + release + '/quotes-00.bin')).status, 401);
  const view = await next.get('view');
  assert.equal(view.status, 200);
  assert.ok((await view.text()).includes(saved));
});

const bookmarks=['MarketDesk.macro.v1.symbols','MarketDesk.macro.v1.notes'];
const asset=(r,n='macro-00.bin')=>'assets/'+r.release+'/'+n;
const page=async user=>{const res=await user.get('view');assert.equal(res.status,200);noStore(res);return res.text()};
async function expectMacro(person,rc,allowed) {
 const html=await page(person);
 assert.ok(html.includes(rc.release));
 assert.equal(html.includes('window.MD_MACRO_META='),allowed);
 assert.equal(html.includes('macro-00.bin'),allowed);
 if(rc.macro)assert.equal(html.includes(rc.macro.meta.sha256),allowed);
 const [get,head]=await Promise.all([person.get(asset(rc)),person.head(asset(rc))]);
 for(const r of [get,head]){
   noStore(r);
   assert.equal(r.status,allowed?200:404);
 }
 if(allowed)assert.equal((await head.arrayBuffer()).byteLength,0);
 else assert.ok(!(await head.text()).includes(rc.assets["macro-00.bin"]));
 if(allowed)assert.equal(await get.text(),rc.assets['macro-00.bin']);
 else assert.ok(!(await get.text()).includes(rc.assets['macro-00.bin']));
}

test('limited macro audience gets metadata, payload and writable personal bookmarks only on the active release',async()=>{
 const {user,publish,call}=await fixture();
 const a=await user(),b=await user();
 const base=await publish();
 const draft=await publish({previous:base.release,readers:[a.id]});
 await Promise.all([expectMacro(a,draft,true),expectMacro(b,draft,false)]);
 assert.equal((await call(asset(draft))).status,401);
 const flags=bookmarks.map(()=>hex(16));
 for(const [i,key] of bookmarks.entries()){
   assert.equal((await a.post('prefs',{key,value:flags[i]})).status,200);
   assert.equal((await b.post('prefs',{key,value:hex(16)})).status,401);
 }
 const [own,other]=await Promise.all([page(a),page(b)]);
 for(const flag of flags){assert.ok(own.includes(flag));assert.ok(!other.includes(flag))}
 assert.ok(!own.includes(b.id));assert.ok(!other.includes(a.id));
});

test('all authenticated readers see same macro data, private notes still differ and are hidden on rollback',async()=>{
 const {user,publish,restore}=await fixture();
 const a=await user(),b=await user();
 const base=await publish();
 const one=await publish({previous:base.release,readers:'all'});
 await Promise.all([expectMacro(a,one,true),expectMacro(b,one,true)]);
 const flags=[hex(16),hex(16)];
 for(const [i,p] of [a,b].entries())assert.equal((await p.post('prefs',{key:bookmarks[1],value:flags[i]})).status,200);
 for(const [i,p] of [a,b].entries()){
   const html=await page(p);
   assert.ok(html.includes(flags[i]));assert.ok(!html.includes(flags[1-i]));
 }
 const two=await publish({previous:one.release,readers:[b.id]});
 await Promise.all([expectMacro(a,two,false),expectMacro(b,two,true)]);
 assert.ok(!(await page(a)).includes(flags[0]));
 for(const p of [a,b]){
   assert.equal((await p.get(asset(one))).status,404);
   assert.equal((await p.get(asset(one,'snap-00.bin'))).status,200);
 }
 assert.equal((await a.post('prefs',{key:bookmarks[1],value:hex(9)})).status,401);
 assert.equal((await restore(base.release,two.release)).status,200);
 await Promise.all([expectMacro(a,base,false),expectMacro(b,base,false)]);
 assert.equal((await b.get(asset(two))).status,404);
 assert.equal((await b.post('prefs',{key:bookmarks[1],value:hex(9)})).status,401);
 assert.ok(!(await page(b)).includes(flags[1]));
 assert.equal((await restore(two.release,base.release)).status,200);
 await Promise.all([expectMacro(a,two,false),expectMacro(b,two,true)]);
 assert.ok((await page(b)).includes(flags[1]));
 assert.equal((await restore(one.release,two.release)).status,200);
 assert.ok((await page(a)).includes(flags[0]));
});

test('logout expires the browser cookie and following requests without it lose access',async()=>{
 const {call,publish,user}=await fixture();
 const base=await publish();
 const current=await publish({previous:base.release,readers:'all'});
 const person=await user();
 assert.notEqual((await person.post('logout',undefined,hex(24))).status,200);
 const result=await person.post('logout');
 assert.equal(result.status,200);noStore(result);
 const cookie=result.headers.get('set-cookie');
 assert.match(cookie,/^md_session=; /);
 assert.match(cookie,/Max-Age=0/);
 assert.match(cookie,/HttpOnly/);
 assert.equal((await call('view')).status,303);
 for(const file of ['macro-00.bin','brief-00.bin','k-000.bin']){
   assert.equal((await call(asset(current,file))).status,401);
 }
});

test('only published immutable releases can be served or restored; truncated two-item lists still activate complete builds',async()=>{
 const {user,publish,activate,restore,stage,status,call}=await fixture();
 const a=await user();
 const base=await publish();
 const next=await publish({previous:base.release,readers:[a.id],pending:true,signed:false});
 for(const file of Object.keys(next.assets))assert.equal((await a.get(asset(next,file))).status,404);
 assert.equal((await restore(next.release,base.release)).status,404);
 assert.equal((await call('admin/activate',{body:next})).status,401);
 assert.equal((await call('admin/restore',{body:{release:next.release,previous:base.release}})).status,401);
 assert.equal((await a.post('admin/restore',{release:next.release,previous:base.release})).status,401);
 assert.equal((await call('admin/status')).status,401);
 const changed={...next.manifest};
 delete changed['recent-00.bin'];
 assert.equal((await activate({...next,manifest:changed})).status,400);
 const incomplete={...next.manifest,'k-002.bin':{sha:hex(32),size:1}};
 assert.equal((await activate({...next,manifest:incomplete})).status,409);
 const invalid={...next.manifest,'k-000.bin':{sha:hex(32),size:1}};
 assert.equal((await activate({...next,manifest:invalid})).status,409);
 for(const readers of [[],[hex(24)],'everyone',null]){
   assert.equal((await activate({...next,macro:{...next.macro,readers}})).status,400);
 }
 assert.equal((await status()).current.release,base.release);
 assert.equal((await activate(next)).status,200);
 assert.equal((await status()).current.release,next.release);
 assert.equal((await activate(next)).status,409);
 assert.equal((await stage(next.release,'k-000.bin',hex(4))).response.status,409);
 for(const [file,bytes] of Object.entries(next.assets)){
   const r=await a.get(asset(next,file));
   assert.equal(r.status,200);assert.equal(await r.text(),bytes);
 }
 assert.equal((await a.get(asset(next,'quotes-01.bin'))).status,404);
});

test('a stale previous release cannot replace the current release during activation or rollback',async()=>{
 const {publish,activate,restore,status}=await fixture();
 const old=await publish();
 const stale=await publish({previous:old.release,pending:true});
 const active=await publish({previous:old.release,readers:'all'});
 assert.equal((await activate(stale)).status,409);
 assert.equal((await restore(old.release,old.release)).status,409);
 assert.equal((await status()).current.release,active.release);
 assert.equal((await activate({...stale,previous:active.release})).status,200);
 assert.equal((await restore(active.release,old.release)).status,409);
 assert.equal((await status()).current.release,stale.release);
});

test('two simultaneous activations against the same revision must not both succeed in one worker',async()=>{
 const {publish,activate,status}=await fixture();
 const base=await publish();
 const drafts=await Promise.all([true,false].map(()=>publish({previous:base.release,pending:true})));
 const replies=await Promise.all(drafts.map(activate));
 assert.deepEqual(replies.map(r=>r.status).sort(),[200,409]);
 assert.equal((await status()).current.release,drafts[replies.findIndex(r=>r.ok)].release);
});

test('concurrent restores to a classic or on-demand release have one winner in the same worker',async()=>{
 const {publish,restore,status}=await fixture();
 const classic=await publish();
 const lazy=await publish({previous:classic.release,readers:'all'});
 const current=await publish({previous:lazy.release});
 const targets=[classic,lazy];
 const replies=await Promise.all(targets.map(r=>restore(r.release,current.release)));
 assert.deepEqual(replies.map(r=>r.status).sort(),[200,409]);
 assert.equal((await status()).current.release,targets[replies.findIndex(r=>r.ok)].release);
});

test('a credential update preserves personal macro selections and blocks the previous login across release types',async()=>{
 const {user,publish}=await fixture();
 const classic=await publish(),a=await user();
 const lazy=await publish({previous:classic.release,readers:[a.id]});
 const note=hex(16);
 assert.equal((await a.post('prefs',{key:bookmarks[1],value:note})).status,200);
 const next=await user(a);
 for(const link of [asset(classic,'quotes-00.bin'),asset(lazy),asset(lazy,'brief-00.bin'),'guide']){
   assert.equal((await a.get(link)).status,401);
   assert.equal((await next.get(link)).status,200);
 }
 assert.equal((await a.get('view')).status,303);
 assert.ok((await page(next)).includes(note));
});

test('stage retries are idempotent and receipts are bound to one exact draft, file and byte count', async()=>{
 const {publish,activate,stage,status,user}=await fixture();
 const a=await user();
 const base=await publish();
 const r=await publish({previous:base.release,pending:true,readers:[a.id]});
 const file='k-000.bin',name='k-001.bin',v=r.assets[file];
 const retry=await stage(r.release,file,v);
 assert.equal(retry.response.status,200);
 assert.match(retry.receipt,/^[a-f0-9]{64}$/);
 assert.equal(retry.receipt,r.receipts[file]);
 assert.equal((await stage(r.release,file,hex(20))).response.status,409);
 const other=await stage('r20261225-'+hex(6),file,v);
 const wrongName=await stage(r.release,'k-002.bin',v);
 const map=r.receipts;
 for(const receipts of [null,[],{}, {...map,[name]:undefined},{...map,[file]:hex(32)},
   {...map,[file]:other.receipt},{...map,[file]:wrongName.receipt},{...map,'k-002.bin':wrongName.receipt}]){
   assert.equal((await activate({...r,receipts})).status,409);
 }
 for(const record of [{...r.manifest[file],size:1},{...r.manifest[file],sha:hex(32)}]){
   assert.equal((await activate({...r,manifest:{...r.manifest,[file]:record}})).status,409);
 }
 assert.equal((await status()).current.release,base.release);
 assert.equal((await activate(r)).status,200);
 assert.equal(await (await a.get(asset(r,file))).text(),v);
 const html=await page(a);
 assert.ok(!Object.values(map).some(value=>html.includes(value)));
});

test('receipts avoid per-file reads and listing during activation even with over 100 objects',async()=>{
 const {publish,activate,stage,io}=await fixture();
 const base=await publish();
 const r=await publish({previous:base.release,pending:true,readers:'all'});
 for(let i=2;i<108;i++){
   const name='k-'+String(i).padStart(3,'0')+'.bin';
   const {response,receipt,record}=await stage(r.release,name,hex(12));
   assert.equal(response.status,200);
   r.manifest[name]=record;
   r.receipts[name]=receipt;
 }
 const before={...io};
 const res=await activate(r);
 assert.equal(res.status,200);
 assert.equal((await res.json()).files,Object.keys(r.manifest).length);
 assert.equal(io.list,before.list);
 assert.ok(io.get-before.get<=4);
 assert.equal(io.set-before.set,2);
});

test('publisher console needs a live viewing session, separate publishing authority and a clean origin',async()=>{
 const {user,publish,call,publisher}=await fixture();
 const base=await publish(),u=await user();
 assert.equal((await call('publish')).status,303);
 const page=await u.get('publish');noStore(page);assert.equal(page.status,200);
 const text=await page.text();
 assert.ok(text.includes('type="password"')&&!text.includes(publisher.authorization.slice(7)));
 assert.ok(page.headers.get('content-security-policy').includes("frame-ancestors 'none'"));
 assert.equal((await u.get('admin/status')).status,401);
 assert.equal((await call('admin/status',{headers:publisher})).status,200);
 assert.equal((await call('admin/status',{headers:{...publisher,origin:'https://not.example.invalid'}})).status,401);
 assert.equal((await call('admin/users',{headers:publisher})).status,401);
 assert.equal((await call('admin/users',{headers:publisher,body:{}})).status,401);
 const batch=await publish({previous:base.release,readers:'all',pending:true});
 assert.equal((await call('admin/activate',{headers:publisher,body:batch})).status,200);
 assert.equal((await call('admin/restore',{headers:publisher,body:{release:base.release,previous:batch.release}})).status,200);
});

test('only the immutable template is cacheable by the app; old sessions and unlisted routes are rejected',async()=>{
 const {user,call,publish}=await fixture();
 const a=await user(),base=await publish(),template='<html><head><!--MD_SESSION--></head><body>'+'v'.repeat(120000)+'</body></html>';
 const r=await publish({previous:base.release,readers:'all',template});
 const value=hex(8);await a.save(value);
 const small=await page(a),full=await(await a.get('view?full=1')).text();
 // The display-only candle and global time adapter add 1.8 KiB; bootstrap must stay under 42 KB.
 assert.ok(small.length<42000&&small.includes(value)&&!small.includes('v'.repeat(100)));
 assert.ok(full.length>120000&&full.includes(value));
 const path='program/'+r.release;
 assert.equal((await call(path)).status,401);
 assert.equal((await a.get('program/'+base.release)).status,404);
 assert.equal((await a.get(path+'/other')).status,404);
 assert.equal((await a.get('delivery')).status,404);
 const raw=await a.get(path);noStore(raw);
 assert.equal(raw.headers.get('Content-Type'),'application/octet-stream');
 assert.equal(await raw.text(),template);
 await user(a);
 assert.equal((await a.get(path)).status,401);
});

// Test the real adapter without any private program or stock data.
async function navFixture(){
 const mod=source.replace(blobImport,mock)+'\nexport {navEdits,renderNav,privateBootstrap}';
 const {navEdits,renderNav,privateBootstrap}=await import('data:text/javascript;base64,'+Buffer.from(mod).toString('base64'));
 const apply=privateBootstrap.match(/const adapt=([\s\S]*?);\s+const source=adapt/)[1];
 const fast=Function('return '+apply)();
 const fixture=navEdits.map(([s])=>s).join('\n');
 const result=renderNav(fixture,navEdits);
 assert.ok(result.includes('/* md-nav-v1 */'));
 assert.equal(fast(fixture,navEdits),result);
 assert.equal(fast(result,navEdits),result);
 for(const other of [fixture.slice(5),fixture+navEdits.at(-1)[0],'old template']){
  assert.equal(fast(other,navEdits),other);
  assert.equal(renderNav(other,navEdits),other);
 }
 const program=navEdits.find(([s])=>s.includes('function requireSeries('))[1].split('function requireSeries(')[0];
 const stocks=Array.from({length:20},(_,rank)=>({rank,k:String(rank)}));
 const files=stocks.map(q=>'test-'+q.k);
 const calls=[],waiting=[],net={},doc={},timers=new Map();
 const input={stocks,cfg:{shards:files,shardOf:stocks.map(q=>q.rank)},document:doc,navigator:{connection:net},
  setTimeout:fn=>{timers.set(fn,fn);return fn},clearTimeout:id=>timers.delete(id),
  unpack:async ([f])=>{calls.push(f);return new Promise((done,fail)=>waiting.push({ok:()=>done({[files.indexOf(f)]:'test'}),fail}))}};
 const nav=Function(...Object.keys(input),`
  const records=new Map(),included=false,jobs=new Map(),queued=[];
  let busy=0,revision=0;
  function required(b){if(!b)throw Error('invalid')}
  function once(f,fn){
   if(!jobs.has(f))jobs.set(f,Promise.resolve().then(fn).finally(()=>jobs.delete(f)));
   return jobs.get(f)
  }
  ${program}
  return {readyK,records,readK,followK,stopK,overK,flyingK};
 `)(...Object.values(input));
 const flush=async()=>{const copy=[...timers.keys()];timers.clear();copy.forEach(fn=>fn());await new Promise(r=>setImmediate(r))};
 const select=(i,visible=()=>true)=>nav.followK(stocks[i],n=>stocks[i+n],visible);
 return {nav,flush,select,stocks,files,calls,waiting,net,doc}
}

test('navigation reuses the pending block, keeps speculative data separate and retries failed reads',async()=>{
 const {nav,flush,select,files,calls,waiting}=await navFixture();
 select(0);await flush();
 assert.deepEqual(calls,files.slice(1,3));
 const pending=nav.readK(files[1]);
 waiting[0].ok();waiting[1].fail(Error('offline'));await pending;await flush();
 assert.equal(calls.length,2);
 assert.equal(nav.records.size,0);assert.equal(nav.readyK.size,1);
 assert.equal(select(1),'已预读');
 assert.equal(nav.records.get(files[1])['1'],'test');
 await flush();
 assert.equal(calls.filter(f=>f===files[2]).length,2);
 assert.ok(nav.flyingK.size<=3);
 for(const t of waiting)t.ok();await flush()
});
test('new selections supersede stale plans, respect reduced data use and cap retained blocks',async()=>{
 const {nav,flush,select,stocks,files,calls,waiting,net,doc}=await navFixture();
 select(0);select(12);await flush();assert.deepEqual(calls,[]);
 for(const state of ['hidden','saveData','slow-2g','away','cancel']){
  nav.stopK();doc.hidden=state==='hidden';net.saveData=state==='saveData';net.effectiveType=state;
  select(3,()=>state!=='away');nav.overK(stocks[9]);if(state==='cancel')nav.stopK();
  await flush();assert.deepEqual(calls,[])
 }
 nav.stopK();
 select(8);select(7);await flush();
 assert.deepEqual(calls,[files[6],files[5]]);
 for(let i=0;i<12;i++){
  nav.overK(stocks[i]);await flush();assert.ok(nav.flyingK.size<=3);
  for(const t of waiting)t.ok();await flush()
 }
 assert.ok(nav.readyK.size<=5);assert.equal(nav.records.size,0)
});

test('incremental daily publish reuses immutable assets and protects macro authorization',async()=>{
 const f=await fixture(),classic=await f.publish(),base=await f.publish({previous:classic.release,readers:'all'});
 const a=await f.user(), rel='r20261225-'+hex(6);
 const view=await f.call('admin/manifest',{headers:f.admin});
 assert.equal(view.status,200);assert.deepEqual((await view.json()).manifest,base.manifest);
 assert.equal((await f.call('admin/manifest')).status,401);
 assert.equal((await f.call('admin/manifest',{headers:f.publisher})).status,401);
 const next=await f.stage(rel,'macro-00.bin','fresh views');
 const manifest={...base.manifest,'macro-00.bin':next.record};
 const req={release:rel,previous:base.release,manifest,macro:base.macro,daily:true,reuse:Object.keys(manifest).filter(x=>x!=='macro-00.bin'),receipts:{'macro-00.bin':next.receipt}};
 const invalid={...req,manifest:{...manifest,'k-000.bin':{...manifest['k-000.bin'],sha:hex(32)}}};
 assert.equal((await f.activate(invalid)).status,409);
 assert.equal((await f.call('admin/activate',{headers:f.publisher,body:req})).status,400);
 assert.equal((await f.activate(req)).status,200);
 assert.equal((await f.status()).current.release,rel);
 assert.equal(await (await a.get('assets/'+rel+'/k-000.bin')).text(),base.assets['k-000.bin']);
 assert.equal(await (await a.get('assets/'+rel+'/macro-00.bin')).text(),'fresh views');
 assert.equal((await f.call('assets/'+rel+'/macro-00.bin')).status,401);
 assert.equal(await (await a.get('guide')).text(),'guide');
 assert.ok((await (await a.get('view?full=1')).text()).includes(rel));
 assert.equal(f.keys().includes(rel+'/k-000.bin'),false);
 assert.equal(f.keys().includes(base.release+'/k-000.bin'),true);
});
test('prune only expired daily objects, never current, live grace, or major anchor; preserve shared refs',async()=>{
 const f=await fixture(),classic=await f.publish(),base=await f.publish({previous:classic.release,readers:'all'});
 const u=await f.user();
 async function daily(previous,changes){
  const rel='r20261225-'+hex(6),manifest={...previous.manifest},receipts={};
  for(const [name,data] of Object.entries(changes)){
   const r=await f.stage(rel,name,data);assert.equal(r.response.status,200);manifest[name]=r.record;receipts[name]=r.receipt;
  }
  const request={release:rel,previous:previous.release,manifest,macro:base.macro,daily:true,reuse:Object.keys(manifest).filter(x=>!(x in changes)),receipts};
  assert.equal((await f.activate(request)).status,200);return request;
 }
 const d1=await daily(base,{'macro-00.bin':'macro1','k-000.bin':'shared-daily'});
 const d2=await daily(d1,{'macro-00.bin':'macro2'});
 const d3=await daily(d2,{'macro-00.bin':'macro3'});
 const opt={headers:f.admin};
 assert.equal((await f.call('admin/prune-plan')).status,401);
 assert.equal((await f.call('admin/prune-plan',{headers:f.publisher})).status,401);
 let plan=await (await f.call('admin/prune-plan',opt)).json();
 assert.equal(plan.keys.length,0);
 f.age(d1.release);f.age(d3.release);
 plan=await (await f.call('admin/prune-plan',opt)).json();
 assert.ok(plan.keys.includes(d1.release+'/manifest'));
 assert.ok(plan.keys.includes(d1.release+'/macro-00.bin'));
 assert.ok(!plan.keys.includes(d1.release+'/k-000.bin'));
 assert.ok(plan.keys.every(k=>k.startsWith(d1.release+'/')));
 assert.equal((await f.restore(d1.release,d3.release)).status,409);
 assert.equal((await f.call('admin/prune',{...opt,body:{current:d3.release,proof:'x'}})).status,409);
 assert.equal((await f.call('admin/prune',{headers:f.publisher,body:{current:d3.release,proof:plan.proof}})).status,401);
 assert.equal((await f.call('admin/prune',{...opt,body:{current:d3.release,proof:plan.proof}})).status,200);
 assert.equal((await u.get('assets/'+d1.release+'/k-000.bin')).status,404);
 assert.equal(await (await u.get('assets/'+d3.release+'/k-000.bin')).text(),'shared-daily');
 assert.equal(await (await u.get('assets/'+d2.release+'/k-000.bin')).text(),'shared-daily');
 assert.equal(await (await u.get('assets/'+d3.release+'/macro-00.bin')).text(),'macro3');
 assert.ok(f.keys().includes(base.release+'/manifest'));
 assert.ok(f.keys().includes(classic.release+'/manifest'));
 const d4=await daily(d3,{'k-000.bin':'different'});
 f.age(d2.release);
 plan=await (await f.call('admin/prune-plan',opt)).json();
 assert.ok(plan.keys.includes(d1.release+'/k-000.bin'));
 assert.ok(!plan.keys.some(k=>k.startsWith(d4.release+'/')));
 assert.equal((await f.call('admin/prune',{...opt,body:{current:d4.release,proof:plan.proof}})).status,200);
 assert.equal(await (await u.get('assets/'+d4.release+'/k-000.bin')).text(),'different');
 assert.equal(await (await u.get('assets/'+d4.release+'/macro-00.bin')).text(),'macro3');
 assert.ok(f.keys().includes(base.release+'/manifest'));
});

import { gzipSync, gunzipSync } from 'node:zlib';
// Synthetic, deterministic cash-session data only. No private assets or credentials.
const digest=b=>createHash('sha256').update(b).digest('hex');
const universe=Array.from({length:4500},(_,i)=>'sz'+String(i).padStart(6,'0'));
const atCN=(s)=>'2026-12-28T'+s+':00+08:00';
function sample(slot='10:00'){
 const date='2026-12-28',ts=atCN(slot);
 return {schema:1,kind:'intraday_snapshot',source:'Tencent Finance qt.gtimg.cn',date,scheduled_slot:slot,
  formal_baseline:'2026-12-25',expected:4500,received:4500,ready:true,missing:[],batch_errors:[],
  capture_started:ts,capture_finished:ts,statuses:{fresh:4499,no_trade_observed:1},
  units:{price:'CNY',pct:'percent vs source previous close',source_volume_raw:'Tencent field 6, unconverted',source_amount_raw:'Tencent field 37, unconverted'},
  rows:universe.map((k,i)=>({k,n:'Fixture',prev_close:10,price:i?11:10,pct:i?10:0,low:i?10:null,open:i?10:null,high:i?11:null,
    source_volume_raw:i?10:0,source_amount_raw:i?1:0,status:i?'fresh':'no_trade_observed',source_time:ts}))}
}
async function intrafixture(t){
 t.mock.method(Date,'now',()=>Date.parse('2026-12-28T15:00:00+08:00'));
 const f=await fixture(),a=await f.user(),b=await f.user(),r=await f.publish();
 const hot=gzipSync(JSON.stringify({codes:universe,date:'2026-12-25',groups:[['b','A',[0,1]],['t','B',[2,3]]]}));
 const brief=gzipSync(JSON.stringify({D:['2026-12-25'],S:universe.map(k=>({k,n:'Fixture'}))}));
 const custom={'brief-00.bin':brief,'hot-00.bin':hot.subarray(0,200),'hot-01.bin':hot.subarray(200)};
 const rel=await f.publish({previous:r.release,custom,template:'x'.repeat(101000)+'<!--MD_SESSION-->'});
 const put=(q,headers=f.admin)=>{
   const body=Buffer.isBuffer(q)?q:gzipSync(JSON.stringify(q));
   return f.call('admin/intraday',{method:'PUT',body,headers:{'x-content-sha256':digest(body),...headers}})
 };
 return {...f,a,b,rel,put}
}
test('snapshots require publisher rights, metadata and archives require a current user, never roll or rewrite the formal release',async t=>{
 const {a,b,rel,admin,call,status,put,publisher,user}=await intrafixture(t);
 const before=await status(),body=gzipSync(JSON.stringify(sample()));
 assert.equal((await put(body,{})).status,401);
 assert.equal((await put(body,publisher)).status,401);
 assert.equal((await put(body,{...admin,origin:'https://example.org'})).status,401);
 assert.equal((await put(body,{...admin,'x-content-sha256':'0'.repeat(64)})).status,400);
 assert.equal((await put(Buffer.alloc(524289))).status,413);
 assert.equal((await put(Buffer.alloc(100))).status,400);
 const res=await put(body);assert.equal(res.status,200);noStore(res);
 const {item}=await res.json();
 assert.equal(item.up,4499);assert.equal(item.flat,0);assert.equal(item.sha,digest(body));
 for(const path of ['intraday','intraday/data/'+item.sha,'intraday/basis/'+item.basis]){
  assert.equal((await call(path)).status,401);
  for(const p of [a,b]){const r=await p.get(path);noStore(r);assert.equal(r.status,200)}
 }
 assert.equal((await a.get('admin/intraday')).status,401);
 assert.equal((await a.get('intraday?date=2026-12-27')).status,404);
 assert.equal((await a.get('intraday/data/wrong')).status,404);
 assert.equal((await a.get('intraday/data/'+item.sha+'/other')).status,404);
 assert.equal(digest(Buffer.from(await(await a.get('intraday/data/'+item.sha)).arrayBuffer())),item.sha);
 const bytes=await(await b.get('intraday/basis/'+item.basis)).arrayBuffer();
 assert.equal(JSON.parse(gunzipSync(bytes)).stocks.length,4500);
 const index=await(await call('admin/intraday',{headers:admin})).json();
 assert.deepEqual(index.slots[0],item);assert.equal(index.formal,'2026-12-25');
 assert.deepEqual(await status(),before);assert.equal(before.current.release,rel.release);
 await user(a);assert.equal((await a.get('intraday')).status,401);
});
test('reject probes, bad OHLC, duplicates, stale/insufficient feeds and false timestamps before writing',async t=>{
 const {a,put,io}=await intrafixture(t);
 const base=io.set;
 for(const change of [
  q=>q.ready=false,q=>q.kind='source_probe',q=>q.scheduled_slot='09:30',q=>q.scheduled_slot='12:00',q=>q.scheduled_slot='13:00',q=>q.scheduled_slot='15:00',
  q=>q.rows[0].status='fresh',q=>q.rows[1].low=12,q=>q.rows[1].source_time=atCN('09:20'),
  q=>q.rows[1].source_time=atCN('10:30'),q=>q.rows[1].k=q.rows[2].k,q=>q.statuses.fresh++,
  q=>q.capture_started=atCN('09:59'),q=>q.capture_finished=atCN('10:21'),
  q=>q.rows[1].pct=1,q=>q.date='2026-12-29',q=>q.units.source_amount_raw='wrong',
  q=>{q.received-=50;q.statuses.fresh-=50;q.missing=q.rows.splice(-50).map(r=>r.k)},
  q=>{q.rows.slice(1,202).forEach(r=>{r.source_time=atCN('09:00');r.status='stale_time'});q.statuses.stale_time=201;q.statuses.fresh-=201}
 ]){
  const q=sample();change(q);assert.equal((await put(q)).status,422,String(change))
 }
 const m=sample();m.rows[1].k='sh600123';assert.equal((await put(m)).status,409);
 const d=sample();d.formal_baseline='2026-12-24';assert.equal((await put(d)).status,409);
 assert.equal(io.set,base);assert.deepEqual((await(await a.get('intraday')).json()).slots,[]);
});
// Superseded by the single-current-slot test at the end of this file.
test('quote-only distances use the previous reference, never change daily actions, periods or OHLC', async()=>{
 const mod=source.replace(blobImport,mock)+'\nexport {intraEdits,compactBootstrap}';
 const {intraEdits,compactBootstrap}=await import('data:text/javascript;base64,'+Buffer.from(mod).toString('base64'));
 assert.doesNotThrow(()=>new Function('return '+compactBootstrap));
 const code=intraEdits.find(([,v])=>v.includes('function mark(q){'))[1];
 const helpers=code.slice(code.indexOf('function mark(q){'),code.indexOf('function project(row,lists){'));
 const api=new Function('current','show','priority',helpers+'\nreturn {point,mark,hit,drawdown}') ;
 const q=Object.freeze({k:'demo',live:true,z:10000,back:-20,i:39});
 const near=Object.freeze({n:39,tags:Object.freeze(['U','near','above']),above:8,below:0,gap:0,dist:0});
 const r={p:[10000],t:near},before={...near,n:38};
 const use=(v)=>api(!!v,()=>v,['U','near','above']);
 const live=use({close:9.45,r:5,raw:{prev_close:9}});
 assert.equal(live.mark(q),10500);
 assert.equal(live.drawdown(q),16);
 const x=live.hit(q,r).t;
 assert.equal(x.gap,5);assert.equal(x.dist,5);
 assert.deepEqual(x.tags,['U','above']);assert.equal(x.above,8);
 assert.equal(live.point(q,r,before),before);
 assert.equal(use(null).point(q,r),near);
 assert.equal(use(null).drawdown(q),20);
 assert.equal(use({r:null}).point(q,r).dist,null);
 assert.equal(use({r:null}).drawdown(q),null);
 assert.equal(use({r:1,close:9.09,raw:{prev_close:9}}).point(q,r).tags.includes('near'),true);
 assert.deepEqual(near.tags,['U','near','above']);
});


test('provisional K is a render-local OHLC row on the formal price basis',async()=>{
 const mod=source.replace(blobImport,mock)+'\nexport {intraEdits}';
 const {intraEdits}=await import('data:text/javascript;base64,'+Buffer.from(mod).toString('base64'));
 const code=intraEdits.find(([,v])=>v.includes('function provisional(q){'))[1];
 const helper=code.slice(code.indexOf('function provisional(q){'),code.indexOf('function readK(t){'));
 const factory=new Function('show','stamp','day',helper+'\nreturn provisional');
 const q=Object.freeze({k:'sh600000',z:10000,i:4,a:Object.freeze([Object.freeze([0,10000,10000,10000,10000,1])])});
 const raw=Object.freeze({status:'fresh',prev_close:9,open:9.09,price:9.45,high:9.54,low:8.91,source_volume_raw:123});
 const when={date:'2026-12-28'},v={r:5,raw};
 const apply=(row,stamp=when)=>factory(()=>row,()=>stamp,'2026-12-25')(q);
 const row=apply(v).row;assert.equal(row[0],null);assert.equal(row[5],123);
 [10100,10500,10600,9900].forEach((n,i)=>assert.ok(Math.abs(row[i+1]-n)<1e-8));
 assert.equal(q.a.length,1);assert.equal(q.a[0][2],10000);
 assert.equal(apply({r:null,raw}),null);
 assert.equal(apply({r:5,raw:{...raw,status:'stale_time'}}),null);
 assert.equal(apply({r:5,raw:{...raw,high:9.1}}),null);
 assert.equal(apply(v,{date:'2026-12-25'}),null);
 assert.ok(intraEdits.some(([,v])=>v.includes('!replay&&end===q.i')));
 assert.ok(intraEdits.some(([,v])=>v.includes('slice.push(t.row)')));
 assert.ok(intraEdits.some(([,v])=>v.includes('mini?(t?1:0):Math.max')));
 assert.ok(intraEdits.some(([,v])=>v.includes('function cardQuote(row,n,live=false)')));
 assert.ok(intraEdits.some(([,v])=>v.includes("date===-1")));
 assert.ok(intraEdits.some(([,v])=>v.includes('cardQuote(row,n,date==null)')));
 assert.ok(!code.includes("<small class="));
});

// Tests use synthetic closes only. Exercise exactly the deployed calculation.
async function firstHelpers(){
 const js=source.replace(blobImport,mock)+'\nexport {firstId,firstStructure,needsFirst,firstBand,readBars};';
 return import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
}
test('supplement requires a missing B1. Never replace a band, local wave, inactive close, or formed row',async()=>{
 const {needsFirst,firstBand}=await firstHelpers();
 const q={live:true,nbar:65,o:5,b:[],w:[],why:'首带待确认'};
 assert.ok(needsFirst(q));
 for(const changes of [{live:false},{b:[[1,2]]},{w:[[1,2]]},{why:''},{why:'起点超过一年'},{o:null},{nbar:15}]){
  assert.equal(firstBand.patch({...q,...changes},[],''),null);
 }
 assert.ok(needsFirst({...q,o:null,why:'未见独立下跌'}));
});
test('the original origin, later B1 pivot, first eligible close pair and day-21 recovery are separate',async()=>{
 const {firstStructure}=await firstHelpers();
 const flat=Array(25).fill(1000), history=flat.concat(970,940,910,850,800,845,878,860);
 const examine=(tail,o=5)=>firstStructure(history.concat(tail).map((v,i)=>[i,v,v,v+10,i===5?700:v-10,1]),o);
 assert.equal(examine([910]).w[0][2],null);
 assert.equal(examine([910,888]).w[0][2],null);
 const x=examine([910,930]);assert.equal(x.o,5);
 assert.deepEqual(x.b[0],[790,888,32,31,null,0,29,31]);
 assert.equal(x.w[0][2],33);
 assert.equal(examine([910,930],null).o,29);
 assert.ok(examine([910,930,...Array(20).fill(740),790]));
 assert.equal(examine([910,930,...Array(21).fill(740),930]),null);
});
test('first-band cache separates corrected closes, reuses macro-only releases, rejects partial histories',async()=>{
 const {firstId,readBars}=await firstHelpers(),x={'index.html':{sha:hex(32)},'k-000.bin':{sha:hex(32),size:8},'macro-00.bin':{access:{meta:{r5:hex(32)}}}};
 const id=firstId(x);
 x['index.html'].sha=hex(32); x['macro-00.bin'].sha=hex(32);
 assert.equal(firstId(x),id);
 x['k-000.bin'].sha=hex(32);assert.notEqual(firstId(x),id);
 assert.throws(()=>readBars('gA==',{nbar:1},[]));
 assert.throws(()=>readBars('',{nbar:1},[]));
});
test('first-band reader is private, read-only and never writes a cache for malformed/legacy data',async()=>{
 const {call,publish,user,keys}=await fixture(),a=await user(),base=await publish();
 const r=await publish({previous:base.release,template:'<html><head><!--MD_SESSION--></head><body>'+'v'.repeat(110000)+'</body></html>'});
 const route='first-band/'+r.release, before=keys();
 assert.equal((await call(route)).status,401);
 assert.equal((await a.post(route,{})).status,405);
 assert.equal((await a.get('first-band/'+base.release)).status,404);
 const response=await a.get(route); noStore(response); assert.equal(response.status,503);
 assert.deepEqual(keys(),before);
});

test('cash turnover readers are private, release tools are immutable and user-scoped',async()=>{
 const {publish,user,call,keys}=await fixture(),a=await user(),b=await user()
 const base=await publish()
 await publish({previous:base.release,readers:[a.id],template:'<!--MD_SESSION-->'+'v'.repeat(120000)})
 const before=keys().slice().sort()
 for(const path of ['amounts/2024-12-12/sh600123','index-pulse','desk-tools/bad'])assert.equal((await call(path)).status,401)
 for(const path of ['minute/sh600123','amounts/2020-12-12/other'])assert.equal((await a.get(path)).status,404)
 assert.equal((await b.get('index-pulse')).status,401)
 const hash=(await page(a)).match(/"adapter":\{"size":\d+,"sha":"([0-9a-f]{64})"/)[1]
 const path='desk-tools/'+hash,res=await a.get(path)
 noStore(res)
 assert.equal(createHash('sha256').update(new Uint8Array(await res.arrayBuffer())).digest('hex'),hash)
 assert.equal((await b.get(path)).status,404)
 assert.deepEqual(keys().slice().sort(),before)
})
test('amount alignment omits wrong symbol, impossible average prices, duplicates and future samples',async()=>{
 const mod=source.replace(blobImport,mock)+'\nexport {amountRows,quoteRead}'
 const {amountRows,quoteRead}=await import('data:text/javascript;base64,'+Buffer.from(mod).toString('base64'))
 const d='2026-01-12',x=[d,10,11,0,0,9,12,100,10.52]
 const rows=[{code:'cn_600123',status:0,hq:[x,x,['2026-01-13',...x.slice(1)],['2026-01-11',10,11,0,0,9,12,100,10000]]}]
 assert.equal(amountRows(rows,'sh600124',d),null)
 assert.deepEqual(amountRows(rows,'sh600123',d).rows,[[d,100,10.52]])
 let calls=0
 await Promise.all(Array.from({length:30},()=>quoteRead('t',1000,async()=>++calls)))
 assert.equal(calls,1)
})

test('quotes go directly into the daily K, no separate intraday UI or reader',()=>{
 assert.doesNotMatch(source,/data-md-curve|data-minute|minuteButton|showMinute|mdMinute|readMinutes|minuteRows/)
 assert.match(source,/replay\.temp/)
 assert.doesNotMatch(source,/indexRibbon|mdIndices|klayers/)
 assert.match(source,/turnover\.amount/)
 assert.match(source,/macroSeries/)
})

// Contract change: the 16 allowed delivery times are not 16 replayable files.
test('all sixteen capture times rotate one verified slot; duplicates are idempotent and backfill cannot replace it',async t=>{
 const {put,io,call,admin,a,keys}=await intrafixture(t);
 const formal=keys().sort();
 let prev;
 for(const slot of ['09:45','10:00','10:15','10:30','10:45','11:00','11:15','11:30','13:15','13:30','13:45','14:00','14:15','14:30','14:40','14:45']){
  const reply=await put(sample(slot));assert.equal(reply.status,200);
  const data=await reply.json();assert.equal(data.unchanged,false);
  if(prev){
   assert.equal((await a.get('intraday/data/'+prev.sha)).status,404);
   assert.equal(data.item.basis,prev.basis);
  }
  prev=data.item;
  for(const r of [await a.get('intraday'),await call('admin/intraday',{headers:admin})]){
   assert.deepEqual((await r.json()).slots,[prev]);
  }
  assert.equal(keys().filter(k=>k.startsWith('intraday-v1/data/')).length,1);
 }
 const base=io.set,retry=await put(sample('14:45'));assert.ok((await retry.json()).unchanged);
 const changed=sample('14:45');changed.rows[1].n='revision';assert.equal((await put(changed)).status,409);
 assert.equal((await put(sample('10:00'))).status,409);
 assert.equal(io.set,base);
 assert.deepEqual((await(await a.get('intraday?date=2026-12-28')).json()).slots,[prev]);
 assert.deepEqual(keys().filter(k=>!k.startsWith('intraday-v1/')).sort(),formal);
 const plan=await(await call('admin/prune-plan',{headers:admin})).json();
 assert.equal(plan.ok,true);assert.ok(!JSON.stringify(plan).includes('intraday-v1/'));
});

async function ccPublish(f,date='2026-12-28',hotDate=date){
 const previous=f.rel.release,release='r'+date.replaceAll('-','')+'-'+hex(6);
 const manifest={...f.rel.manifest},receipts={};
 const hot=gzipSync(JSON.stringify({codes:universe,date:hotDate,groups:[['b','A',[0,1]],['t','B',[2,3]]]}));
 const brief=gzipSync(JSON.stringify({D:['2026-12-25',date],S:universe.map(k=>({k,n:'Fixture'}))}));
 for(const [name,bytes] of Object.entries({'brief-00.bin':brief,'hot-00.bin':hot.subarray(0,200),'hot-01.bin':hot.subarray(200)})){
  const file=await f.stage(release,name,bytes);
  manifest[name]=file.record;receipts[name]=file.receipt;
 }
 const res=await f.activate({previous,release,manifest,reuse:Object.keys(manifest).filter(k=>!(k in receipts)),receipts,daily:true});
 assert.equal(res.status,200);
 const out=await res.json();
 assert.deepEqual((await f.status()).current,{release});
 return out;
}
const ccRetry=(f,current,headers=f.admin)=>f.call('admin/intraday-cleanup',{body:{current},headers});
test('verified close retires every temporary key and old SHA, no reopening on rollback; privileged retry is idempotent',async t=>{
 const f=await intrafixture(t),prior=f.rel.release;
 const {item}=await(await f.put(sample())).json();
 const formal=f.keys().filter(k=>!k.startsWith('intraday-v1/'));
 const r=await ccPublish(f);
 assert.ok(r.intradayCleanup.ok);assert.equal(r.intradayCleanup.deleted,4);
 assert.ok(formal.every(k=>f.keys().includes(k)));
 assert.equal(f.keys().filter(k=>k.startsWith('intraday-v1/')).length,0);
 for(const path of ['intraday?date='+item.date,'intraday/data/'+item.sha,'intraday/basis/'+item.basis])
  assert.equal((await f.a.get(path)).status,404);
 const index=await(await f.a.get('intraday')).json();
 assert.deepEqual(index.dates,[]);assert.deepEqual(index.slots,[]);assert.equal(index.formal,item.date);
 assert.equal((await ccRetry(f,r.release,f.publisher)).status,401);
 assert.equal((await ccRetry(f,prior)).status,409);
 assert.equal((await(await ccRetry(f,r.release)).json()).deleted,0);
 assert.equal((await f.restore(prior,r.release)).status,200);
 assert.equal((await f.put(sample('11:00'))).status,409);
 assert.deepEqual((await(await f.a.get('intraday')).json()).slots,[]);
});
test('early clock or mismatched startup dates skip destructive cleanup without blocking activation',async t=>{
 const f=await intrafixture(t);
 await f.put(sample());
 const before=f.keys().filter(k=>k.startsWith('intraday-v1/'));
 const mismatch=await ccPublish(f,'2026-12-28','2026-12-25');
 assert.equal(mismatch.intradayCleanup.ok,false);
 assert.deepEqual(f.keys().filter(k=>k.startsWith('intraday-v1/')),before);
 assert.equal((await f.restore(f.rel.release,mismatch.release)).status,200);
 const future=await ccPublish(f,'2026-12-29');
 assert.equal(future.intradayCleanup.reason,'not_closed');
 assert.deepEqual(f.keys().filter(k=>k.startsWith('intraday-v1/')),before);
});
test('a later day sharing a basis survives cleanup retry for the previous release',async t=>{
 const f=await intrafixture(t);
 const r=await ccPublish(f);
 t.mock.method(Date,'now',()=>Date.parse('2026-12-29T10:30:00+08:00'));
 const snap=JSON.parse(JSON.stringify(sample()).replaceAll('2026-12-28','2026-12-29').replaceAll('2026-12-25','2026-12-28'));
 const p=await f.put(snap);assert.equal(p.status,200);const {item}=await p.json();
 const rr=await ccRetry(f,r.release);assert.equal(rr.status,200);
 assert.deepEqual((await(await f.a.get('intraday')).json()).slots,[item]);
 for(const k of ['basis/'+item.basis,'data/'+item.sha])assert.equal((await f.a.get('intraday/'+k)).status,200);
});

test('resumable close sweeps pre-upgrade ledgers and verified orphans, keeps newer day sharing the same basis',async t=>{
 t.mock.method(Date,'now',()=>Date.parse('2026-12-29T11:30:00+08:00'));
 const module=source.replace(blobImport,mock)+'\nexport {reapSnapshots,storeData,closedKey,dayKey,INTRA}';
 const {reapSnapshots,storeData,closedKey,dayKey,INTRA,keys}=await import('data:text/javascript;base64,'+Buffer.from(module).toString('base64'));
 const s=storeData(),rel='r20261228-'+hex(6),cut='2026-12-28',next='2026-12-29';
 const shared=hex(32),oldBasis=hex(32),later=hex(32),old1=hex(32),old2=hex(32);
 await s.setJSON('current',{release:rel});await s.setJSON(closedKey,cut);
 await s.setJSON(INTRA+'dates',[next,cut]);
 await s.setJSON(dayKey(cut),[old1,old2].map(sha=>({sha,basis:shared,date:cut})));
 await s.setJSON(dayKey(next),[{sha:later,basis:shared,date:next}]);
 for(const h of [shared,oldBasis])await s.setJSON(INTRA+'basis/'+h,{});
 for(const h of [old1,old2,later])await s.setJSON(INTRA+'data/'+h,{});
 const payload=gzipSync(JSON.stringify({date:cut,kind:'intraday_snapshot'})),orphan=INTRA+'data/'+digest(payload);
 await s.set(orphan,Uint8Array.from(payload).buffer);
 const protectedKey=INTRA+'future-protocol/private';
 await s.setJSON(protectedKey,{});
 const del=s.delete;
 s.delete=async k=>{if(k===orphan)throw Error('injected storage failure');return del(k)};
 await assert.rejects(()=>reapSnapshots(s,rel,cut),/delete_failed/);
 assert.ok(keys().includes(orphan));
 s.delete=del;
 const result=await reapSnapshots(s,rel,cut);
 assert.equal(result.pending,0);
 for(const k of [orphan,dayKey(cut),INTRA+'data/'+old1,INTRA+'data/'+old2,INTRA+'basis/'+oldBasis])assert.ok(!keys().includes(k));
 for(const k of [protectedKey,closedKey,'current',dayKey(next),INTRA+'data/'+later,INTRA+'basis/'+shared])assert.ok(keys().includes(k));
 assert.deepEqual(await s.get(INTRA+'dates',{type:'json'}),[next]);
 assert.equal((await reapSnapshots(s,rel,cut)).deleted,0);
});

test('both user editions request the latest quote only; no slot picker or archive cache',async()=>{
 const mod=source.replace(blobImport,mock)+'\nexport {intraEdits,extraPatches}';
 const {intraEdits,extraPatches}=await import('data:text/javascript;base64,'+Buffer.from(mod).toString('base64'));
 const feed=intraEdits.find(([,v])=>v.includes('function provisional(q){'))[1];
 assert.match(feed,/res\.slots\.at\(-1\)/);
 assert.match(feed,/releasePrior\(\)/);
 assert.match(feed,/res\.formal>day/);
 for(const edition of [false,true]){
  const bundle=JSON.stringify([intraEdits,...extraPatches(edition)]);
  assert.doesNotMatch(bundle,/mdSlot|mdFeed\.menu|remember\.has\(a.sha\)|remember\.set\(a.sha/);
  assert.match(bundle,/wdActions/);
  assert.match(bundle,/wgPick/);
 }
});

test('both desk editions mount scoped styles with no external assets or preference writes',async()=>{
 const mod=source.replace(blobImport,mock)+'\nexport {extraPatches,renderNav,privateBootstrap,toolBytes}';
 const {extraPatches,renderNav,privateBootstrap,toolBytes}=await import('data:text/javascript;base64,'+Buffer.from(mod).toString('base64'));
 const fast=Function('return '+privateBootstrap.match(/const adapt=([\s\S]*?);\s+const source=adapt/)[1])();
 for(const edition of [false,true]){
  const groups=extraPatches(edition),sheets=[];
  const mount={append(node){sheets.push(node)}};
  const document={createElement(tag){assert.equal(tag,'style');return {}},head:mount};
  const edits=groups.at(-1);
  const body=edits.map(([needle])=>needle).join('\n');
  const result=renderNav(body,edits,true);
  assert.equal(fast(body,edits,true),result);
  assert.notEqual(result,body);
  const theme=Function('document','wdStyle','activeTheme','chartThemes',result+'\nreturn canvasThemeColor')(document,{},'dark',{});
  assert.equal(theme('#63758b'),'#a1adbf');
  assert.equal(theme('#abc'),'#abc');
  assert.equal(sheets.filter(n=>n.id==='md-desk-style').length,1);
  if(edition){
   const group=groups.find(g=>g.some(([,v])=>v.includes('md-macro-style')));
   const [prefix]=group[0];
   const snippet=renderNav(prefix,group,true);
   assert.equal(fast(prefix,group,true),snippet);
   Function('document','root',snippet.slice(0,snippet.indexOf(prefix)))(document,mount);
   assert.equal(sheets.at(-1).id,'md-macro-style');
  }else assert.ok(!JSON.stringify(groups).includes('md-macro-style'));
  for(const n of sheets.filter(n=>n.id)){
   assert.match(n.textContent,/prefers-reduced-motion/);
   assert.match(n.textContent,/focus-visible/);
   assert.doesNotMatch(n.textContent,/@import|url\s*\(|<\/script/i);
  }
  assert.ok(toolBytes[Number(edition)].length<56*1024);
 }
});

test('desk appearance picker follows the existing options, single change hook and saved preference',async()=>{
 const mod=source.replace(blobImport,mock)+'\nexport {extraPatches,renderNav}';
 const {extraPatches,renderNav}=await import('data:text/javascript;base64,'+Buffer.from(mod).toString('base64'));
 for(const brief of [false,true]){
  const group=extraPatches(brief).find(g=>g.some(([,s])=>s.includes('function mountDeskControls()')));
  assert.ok(group);
  const body=group.map(([s])=>s).join('\n');
  const code=renderNav(body,group,true);
  assert.notEqual(code,body);
  assert.doesNotMatch(code,/localStorage|mdStore|fetch\(/);
  // The private template may change independently. Skip this patch as a unit on drift.
  assert.equal(renderNav(group[0][0],group,true),group[0][0]);
  const changes=[],byId={},classes=[];
  function node(){
   return {children:[],matches(){return false},append(...xs){this.children.push(...xs)},
    setAttribute(k,v){this[k]=v},addEventListener(k,f){this[k]=f},
    set id(value){byId[value]=this},get id(){return Object.keys(byId).find(k=>byId[k]===this)},
    querySelector(){return this.children.find(x=>x.children[0].checked).children[0]},focus(){this.hit=true}};
  }
  const tools=node(),select=node(),date=node(),io=node();
  date.matches=()=>true;
  tools.closest=()=>({classList:{add:s=>classes.push(s)}});
  select.options=['light','soft','dark'].map(value=>({value,textContent:value}));
  select.parentElement=tools;select.value='soft';
  tools.append(date,select,io);
  select.before=x=>tools.children.splice(1,0,x);
  select.dispatchEvent=e=>changes.push([e.type,e.bubbles,select.value]);
  const document={createElement:node,addEventListener(){},getElementById:k=>k==='themeSelect'?select:byId[k],
   querySelectorAll:()=>byId.deskTones.children.map(label=>label.children[0])};
  const mount=Function('document','initTheme','hookMacro','$','value',code+'\nreturn mountDeskControls');
  const again=mount(document,()=>{},()=>{},()=>select,'dark');
  again();
  assert.deepEqual(classes,['deskReady']);
  assert.equal(select.hidden,true);
  assert.ok(byId.deskTools.children.includes(io));
  assert.deepEqual(byId.deskTools.children.slice(-2),[byId.tone,byId.deskTones]);
  assert.equal(byId.deskTones.hidden,true);
  assert.equal(byId.tone['aria-controls'],'deskTones');
  byId.tone.onclick();
  assert.equal(byId.tone['aria-expanded'],'true');
  byId.deskTones.onkeydown({key:'Escape',preventDefault(){},stopPropagation(){}});
  assert.ok(byId.tone.hit&&byId.deskTones.hidden);
  assert.doesNotMatch(source,/logout\.(?:title|textContent)\s*=|title="退出"/);
  assert.ok(byId.deskStatus.children.includes(date));
  assert.deepEqual(byId.deskEnd.children,[byId.deskStatus,byId.deskTools]);
  assert.equal(tools.children.at(-1),byId.deskEnd);
  const picker=byId.deskTones,radios=document.querySelectorAll();
  assert.equal(picker.role,'radiogroup');
  assert.deepEqual(radios.map(r=>[r.type,r['aria-label'],r.checked]),[
   ['radio','light',false],['radio','soft',false],['radio','dark',true]]);
  picker.change({target:radios[2]});
  radios[1].checked=true;
  picker.change({target:radios[1]});
  assert.deepEqual(changes,[['change',true,'soft']]);
 }
});

test('all three desk palettes keep text and price moves legible on data, chrome and selection',async()=>{
 const mod=source.replace(blobImport,mock)+'\nexport {deskSurface}';
 const {deskSurface}=await import('data:text/javascript;base64,'+Buffer.from(mod).toString('base64'));
 const Y=hex=>hex.match(/../g).map(n=>parseInt(n,16)/255)
  .map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4)
  .reduce((y,c,i)=>y+c*[.2126,.7152,.0722][i],0);
 for(const theme of ['','[data-theme=soft]','[data-theme=dark]']){
  const palette=deskSurface.split('html:root'+theme+'{')[1].split('}')[0];
  const colors=Object.fromEntries([...palette.matchAll(/--(?:ui|desk)-(\w+):#([0-9a-f]{6});/g)].map(([,k,h])=>[k,Y(h)]));
  for(const f of ['ink','mid','dim','up','down','blue'])for(const b of ['blank','pick','tool','rail']){
   const [lo,hi]=[colors[f],colors[b]].sort((a,b)=>a-b);
   assert.ok((hi+.05)/(lo+.05)>=4.5,[theme,f,b].join(' '));
  }
 }
});

test('one stock filter disclosure works across scan, observation and promotion in both builds',async()=>{
 const mod=source.replace(blobImport,mock)+'\nexport {extraPatches,renderNav,privateBootstrap}';
 const {extraPatches,renderNav,privateBootstrap}=await import('data:text/javascript;base64,'+Buffer.from(mod).toString('base64'));
 const adapt=Function('return '+privateBootstrap.match(/const adapt=([\s\S]*?);\s+const source=adapt/)[1])();
 for(const edition of [false,true]){
  const group=extraPatches(edition).find(g=>g.some(([,js])=>js.includes('function toggleFilters()')));
  const fixture=group.map(([s])=>s).join('\n'),out=renderNav(fixture,group,true);
  assert.equal(adapt(fixture,group,true),out);
  assert.notEqual(out,fixture);
  const drift=fixture+group[0][0];assert.equal(renderNav(drift,group,true),drift);
  assert.doesNotMatch(out,/baseSummary|baseButtons|panels\(\)\.visible/);
  for(const id of ['mainVenue','clearAll'])assert.equal(out.split('id="'+id+'"').length,2);
  const code=group.find(([,s])=>s.includes('function toggleFilters()'))[1].split('function startBar')[0];
  const row=group.find(([,s])=>s.includes('const bar=$(\'collection\')'))[1];
  for(const view of [0,2,3]){
   const panel={fold:true},elm={collection:{replaceChildren(){this.innerHTML=''}},picker:{}},grid={detail:false};
   const toggle=Function('view','elm','gridState','p',`
    const document={querySelector:()=>null},resizeDraw=()=>{},panels=()=>p,$=k=>elm[k]
    const watch5={tab:()=>''},wgTools=()=>'<div id="wgTools"></div>',I=()=>'',countStage=()=>0
    const stockTags=()=>['lead'],rulesFor=()=>[]
    function picker(){let f={},isWatch=view>=2,detail=view===3&&gridState.detail
     ${row}
    }
    ${code}
    picker();return toggleFilters`)(view,elm,grid,panel);
   for(const hidden of [true,false,true,false]){
    assert.equal(elm.picker.hidden,hidden);
    assert.equal(elm.collection.hidden,false);
    assert.equal(elm.collection.innerHTML.split('aria-controls="picker"').length,2);
    assert.ok(elm.collection.innerHTML.includes('aria-expanded="'+!hidden+'"'));
    assert.equal(elm.collection.innerHTML.includes('collectionTabs'),view>=2);
    toggle();
   }
   if(view===3){grid.detail=true;toggle();assert.ok(elm.collection.hidden&&elm.picker.hidden)}
  }
 }
});

test('replay dates take priority over refresh hints and disable exports until latest',async()=>{
 const mod=source.replace(blobImport,mock)+'\nexport {extraPatches}';
 const {extraPatches}=await import('data:text/javascript;base64,'+Buffer.from(mod).toString('base64'));
 const code=extraPatches(true).flat().find(([,s])=>s.includes('function deskStamp()'))[1].split('function tabs(){')[0];
 const day='2026-12-29',past='2026-12-28';
 for(const macro of [false,true]){
  const io={},chip={hasAttribute:()=>false,setAttribute(){}},date={value:past,max:day};
  const document={querySelector:s=>s.includes('data-do=io')?io:null};
  const tick=Function('document','macroActive','day','date','chip',`
   const $=()=>chip,view=1,deskMode='market',RD={selected:()=>date.value}
   const mdFeed={ready:true,caption:()=>'12-29 收盘'},macroHost={shadowRoot:{getElementById:()=>date}}
   ${code}
   return deskStamp`)(document,macro,day,date,chip);
  tick();assert.equal(chip.textContent,past+' 回放');assert.equal(io.disabled,true);
  date.value=day;tick();assert.match(chip.textContent,/刷新/);assert.equal(io.disabled,false);
 }
});

test('graphite and black use neutral surfaces and one visible swatch ring',async()=>{
 const mod=source.replace(blobImport,mock)+'\nexport {deskSurface}';
 const {deskSurface:css}=await import('data:text/javascript;base64,'+Buffer.from(mod).toString('base64'));
 const channels=hex=>(hex.length===3?hex.replace(/./g,c=>c+c):hex).match(/../g).map(v=>parseInt(v,16));
 const luminance=hex=>channels(hex).map(n=>n/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4)
   .reduce((v,n,i)=>v+n*[.2126,.7152,.0722][i],0);
 const tone=t=>Object.fromEntries([...css.split('html:root'+(t?'[data-theme='+t+']':'')+'{')[1].split('}')[0]
  .matchAll(/--(?:ui|desk)-(\w+):#([a-f0-9]{3,6});/g)].map(([,k,v])=>[k,v]));
 for(const t of ['', 'soft','dark']){
  const colors=tone(t);
  for(const key of ['blank','bar','tool','rail']){
   const rgb=channels(colors[key]);
   assert.ok(Math.max(...rgb)-Math.min(...rgb)<=5,t+' '+key);
  }
  const [lo,hi]=[colors.blue,colors.bar].map(luminance).sort((a,b)=>a-b);
  assert.ok((hi+.05)/(lo+.05)>=4.5,t+' checked ring');
 }
 assert.ok(channels(tone('dark').blank)[0]+25<channels(tone('soft').blank)[0]);
 assert.match(css,/#deskTones input:checked:before\{[^}]*outline:[^}]*solid var\(--blue\)/);
 assert.doesNotMatch(css,/#deskTones input:checked::?after|--check:/);
});

test('both authenticated tool editions unpack exactly in application order',async()=>{
 const mod=source.replace(blobImport,mock)+'\nexport {privateBootstrap,toolBytes,firstEdits,intraEdits,navEdits,briefEdits,extraPatches}';
 const m=await import('data:text/javascript;base64,'+Buffer.from(mod).toString('base64'));
 const unpack=Function('return '+m.privateBootstrap.match(/const unpackEdits=([\s\S]*?);\s+const patch=unpackEdits/)[1])();
 for(const brief of [false,true]){
  const code=gunzipSync(m.toolBytes[Number(brief)]).toString(),more=m.extraPatches(brief);
  assert.deepEqual(unpack(code),{first:m.firstEdits,intra:m.intraEdits,nav:m.navEdits,brief:brief?m.briefEdits:null,more});
  const group=more.find(g=>g.some(([,js])=>js.includes('function toggleFilters()')));
  const out=group.map(([,s])=>s).join('\n');
  assert.doesNotMatch(out,/id="sectorPart"|class="mainTools"/);
  assert.match(out,/new Set\(\[\.\.\.principal,\.\.\.extraRange,\.\.\.splitTime\]/);
  assert.match(out,/p\.lengths=p\.extra=!p\.fold/);
 }
});

test('scope selection is unique, preserves the intersection in either direction and survives an empty result',async()=>{
 const mod=source.replace(blobImport,mock)+'\nexport {extraPatches}';
 const {extraPatches}=await import('data:text/javascript;base64,'+Buffer.from(mod).toString('base64'));
 for(const edition of [false,true]){
  const groups=extraPatches(edition);
  const stock=groups.flat().find(([,s])=>s.includes('function wgRows()'))[1];
  assert.equal(stock.split('id="topicFind"').length,2);
  const setup=stock.slice(stock.indexOf('const wgModes='),stock.indexOf('function wgTools('));
  const rows=[{ind:['','A'],tags:['B','C']},{ind:['','A'],tags:['D']},{ind:['','Z'],tags:['B']}];
  const f={part:'A',topic:'B'};
  const perform=()=>rows.filter(q=>(!f.part||q.ind[1]===f.part)&&(!f.topic||q.tags.includes(f.topic)));
  for(const view of [0,2,3]){
   const scan=Function('view','F','perform',setup+'\nreturn mode=>{wgModes[view]=mode;return wgRows()}')(view,()=>f,perform);
   for(const mode of [0,1,2]){
    assert.deepEqual(scan(mode),[rows[0]]);
    assert.deepEqual(f,{part:'A',topic:'B'});
   }
   f.topic='none';
   assert.deepEqual(scan(2),[]);
   assert.equal(f.topic,'none');
   f.topic='B';
  }
  const fail=Function('F','perform',setup+'\nconst view=0;return wgRows')(()=>f,()=>{throw Error('interrupted')});
  assert.throws(fail,/interrupted/);
  assert.deepEqual(f,{part:'A',topic:'B'});
 }
});

test('stock controls have one disclosure, inline validation and inset select arrows in both editions',async()=>{
 const mod=source.replace(blobImport,mock)+'\nexport {deskSurface,macroSurface,extraPatches}';
 const {deskSurface,macroSurface,extraPatches}=await import('data:text/javascript;base64,'+Buffer.from(mod).toString('base64'));
 for(const sheet of [deskSurface,macroSurface]){
  assert.match(sheet,/@media\(forced-colors:none\)/);
  assert.match(sheet,/right 7px center/);
  assert.match(sheet,/padding-inline-end:21px/);
 }
 assert.match(deskSurface,/\.railtools \.search\{height:38px;border-radius:10px/);
 assert.match(deskSurface,/#collection:before\{[^}]+border-radius:10px/);
 for(const edition of [false,true]){
  const edits=extraPatches(edition).flat();
  const changes=edits.filter(([from])=>/finishAux|editorFoot|auxResult|\$\('matches'\)/.test(from));
  assert.ok(changes.length>=4);
  const replacement=changes.map(([,s])=>s).join('\n');
  assert.doesNotMatch(replacement,/finishAux|收起看图|editorFoot|auxResult|\$\('matches'\)/);
  assert.match(replacement,/id="auxError" role="alert"/);
 }
});

test('changing the sector view keeps chart focus and selecting all clears the intersection',async()=>{
 const mod=source.replace(blobImport,mock)+'\nexport {extraPatches}';
 const {extraPatches}=await import('data:text/javascript;base64,'+Buffer.from(mod).toString('base64'));
 for(const edition of [false,true]){
  const handler=extraPatches(edition).flat().find(([,s])=>s.startsWith("if('wgmode'in d)"))[1];
  for(const view of [0,2,3]){
   const state={part:'A',topic:'B'},modes={};
   const renders=[];
   const click=Function('view','f','wgModes','render','storePrefs','document','let presetTag="demo";return d=>{'+handler+'\n}')(view,state,modes,(...args)=>renders.push(args),()=>{},{querySelector:()=>null});
   for(const m of [1,2,2,0]){
    click({wgmode:String(m)});
    assert.equal(modes[view],m);
    assert.deepEqual(state,m?{part:'A',topic:'B'}:{part:'',topic:''});
   }
   assert.deepEqual(renders,[[true,true],[true,true],[true,true]]);
  }
 }
});

async function styleView(deps={}){
 const mod=source.replace(blobImport,mock)+'\nexport {styleEdits,renderNav}';
 const {styleEdits,renderNav}=await import('data:text/javascript;base64,'+Buffer.from(mod).toString('base64'));
 const [core,members]=styleEdits.map(v=>v[1]);
 const feed=core.slice(0,core.indexOf('const heatListA='));
 const list=members.slice(0,members.indexOf('const bkeys='));
 const data={sessions:[],day:'2026-01-05',R6:{scanned:true},by:new Map(),...deps};
 const api=Function(...Object.keys(data),feed+list+`
 let idx=0,days=[],state={bucket:'@ten'};
 const qOf=i=>[...by.values()].find(q=>q.rank===i);
 return {read(r,i){days=[r];sk=i;return [skValue(r,'ten'),skMembers().map(x=>x.k)]},sum:r=>skTotals(r,'ten'),
  format(r,i,x){sk=i;return skText(r,x)},menu:skNames}`)(...Object.values(data));
 assert.equal(renderNav(styleEdits[0][0],styleEdits,true),styleEdits[0][0]);
 return api
}

test('style grid separates declines, failed seals, promotions and first boards and converts STAR shares once',async()=>{
 const quotes=[['sz000001',10,2],['sh688001',20,1],['sz000002',-5,0],['sh600002',-10,0],['sz000003',0,0]];
 const view=await styleView({by:new Map(quotes.map(([k],rank)=>[k,{rank,n:k}]))});
 const r={d:'2026-01-06',style:{},mean:3,y6:new Map([[0,1],[2,1]]),shares6:{ten:quotes.map(([k,x,height],id)=>({
  k,r:x,height,id,amt:2,dn:id===3,broken:id===2,raw:{source_volume_raw:id===1?1000000:10000}
 }))}};
 r.style.ten=view.sum(r);
 for(const [idx,n,ids] of [[3,2,[0,1]],[21,1,[1]],[12,1,[0]],[4,1,[3]],[5,40,[0,1]],[6,2,[0,2]],
  [7,2.5,[0,2]],[9,50,[0]],[10,1,[2]],[11,40,[0,1]],[13,20,[3]],[14,2,[0,1]],[15,2,[2,3]],
  [16,2,[0,1]],[17,2,[2,3]],[18,1,[2]],[19,10,[0,1,2,3,4]],[20,5,[0,1,2,3,4]]]){
   assert.deepEqual(view.read(r,idx),[n,ids.map(i=>quotes[i][0])],view.menu[idx])
 }
 r.shares6.ten[1].amt=null;r.shares6.ten[1].raw.source_volume_raw=null;
 r.style.ten=view.sum(r);
 assert.deepEqual(view.read(r,19),[null,[]]);assert.deepEqual(view.read(r,20),[null,[]]);
 assert.equal(view.format(r,4,0),'0');
 assert.equal(view.format(r,19,null),'');
 assert.equal(view.format(r,19,10),'10.0');
 assert.equal(view.format({d:'2026-01-03'},19,10),'≈10.0')
});

test('historical style uses dated masks, exact thresholds and never borrows a later bar',async()=>{
 const codes=[['B'],['A']],dates=['2026-01-01','2026-01-02','2026-01-05'];
 const cut=Object.freeze({d:dates[1],style:{ten:[2,0,0,1,0,50,1,10,0,100,0,50]}});
 const last={d:dates[2],style:{ten:[2,0,0,0,0,50,0,null,null,null,0,0]}};
 const api=await styleView({cn:2,tapeDB:{codes},sessions:[{d:dates[0]},cut,last],lastSession:2,
  snapshotLoad(){},styleHas:(i,j,k)=>k==='ten'&&j>0,D:dates,
  by:new Map([['A',{rank:0,prev:9400,amtNow:7,_last:[[1,0,9500,0,0,20000],[2,0,9450,0,0,60000]]}],
   ['B',{rank:1,prev:11000,amtNow:8,_last:[[1,0,11000,0,0,10000],[2,0,10900,0,0,80000]]}]]),
  refList:[null,new Map([[0,[0,2,1,0]]]),new Map()],fullClose:[10000,11000,10900,10000,9500,9450]});
 assert.deepEqual(api.read(cut,17),[1,['A']]);
 assert.deepEqual(api.read(cut,12),[1,['B']]);
 assert.deepEqual(api.read(cut,20),[3,['B','A']]);
 assert.equal(api.read(cut,19)[0],.3);
 assert.equal(api.read(last,19)[0],15);
 assert.deepEqual(api.read(last,15),[1,['B']]);
 assert.deepEqual(api.read(last,12),[0,[]]);
 assert.deepEqual(api.read(last,9),[null,[]]);
 assert.deepEqual(api.read({...cut,d:'2025-12-01'},17),[null,[]]);
 assert.deepEqual(api.read({...cut,style:{}},3),[1,['B']]);
});

test('macro calendar uses the same four actions, remains independent of trading days and stops on leaving',async()=>{
 const mod=source.replace(blobImport,mock)+'\nexport {macroBarEdits,deskSurface}';
 const {macroBarEdits,deskSurface}=await import('data:text/javascript;base64,'+Buffer.from(mod).toString('base64'));
 const code=macroBarEdits.map(p=>p[1]).join('\n');
 assert.match(code,/createElement\('select'\)/);
 assert.match(code,/new Option\(d,d\)/);
 assert.match(code,/asOf\(next\(until,1\),true\)/);
 assert.match(code,/!macroActive\|\|macroHost.hidden/);
 assert.match(code,/x=>x.stop\(\)/);
 assert.match(deskSurface,/body\.watching #rail \.railtools\{display:none\}/);
});

test('history dropdown retains an observed live date and requesting it resumes latest quotes',async()=>{
 const mod=source.replace(blobImport,mock)+'\nexport {extraPatches}';
 const {extraPatches}=await import('data:text/javascript;base64,'+Buffer.from(mod).toString('base64'));
 for(const edition of [false,true]){
  const edits=extraPatches(edition).find(g=>g.some(([,to])=>to.includes('seenLiveDate=\'\'')));
  assert.ok(edits);
  const moveStart=edits.find(([from])=>from.startsWith('function moveTo(i,keep=false)'))[1];
  const moveEnd=edits.find(([from])=>from.startsWith('if(idx===lastI)pause()'))[1].split('\n function date(')[0];
  const dates=edits.find(([from])=>from==='let r=days[idx],hist0=!now()')[1];
  const fixture=Function(`
   let idx=2,lastI=1,start=0,marketFollow=true,frame=true,chosen=0,paused=0;
   const day='2026-12-30',today='2026-12-31',days=[{d:'2026-12-29'},{d:day},{d:today}];
   const state={page:0,sel:null,rankOffset:0,b:{sort:'rank5'},t:{sort:'rank5'},role:'all',panel5:'members'},member={chosen:false},st=()=>member;
   let selectedMember=null;const intr=()=>idx>lastI&&frame,now=()=>idx>=lastI,pause=()=>paused++,gather=()=>{},step=(n,a,b)=>Math.max(a,Math.min(b,n));
   const mdFeed={latestDay:()=>today,ready:false,suspend(){frame=false},choose(){chosen++;frame=true}},syncTape=()=>{days.length=2;if(frame&&marketFollow){days.push({d:today});idx=2}else idx=Math.min(idx,lastI)};
   const location={reload(){throw Error('no reload during trading')}};
   ${moveStart}
    idx=step(i,start,lastI)
    if(!keep)pause()
    state.page=0;state.sel=null;selectedMember=null;st().page=0
    state.rankOffset=0
    if(!st().chosen)st().id=null
    else if(st().id!=null)gather()
    if(!now()){state.clip5=null;state.hold5=null;if(state.panel5==='waves')state.panel5='members'}
    if(!now())for(let s of [state.b,state.t])if(['major','mgap','nFav'].includes(s.sort)){s.sort='rank5';s.dir=1}
    if(!now()&&['major','fav5'].includes(state.role))state.role='all'
    ${moveEnd}
   function dates(){${dates}\nreturn {dateOptions,navEnd,hist0,idx,frame,chosen,marketFollow}}
   return {moveTo,dates}
  `)();
  fixture.moveTo(1);let a=fixture.dates();assert.equal(a.idx,1);assert.equal(a.frame,false);assert.equal(a.marketFollow,false);
  assert.deepEqual(a.dateOptions,[[0,'2026-12-29'],[1,'2026-12-30'],[2,'2026-12-31']]);assert.equal(a.navEnd,2);assert.equal(a.hist0,true);
  fixture.moveTo(2);a=fixture.dates();assert.equal(a.idx,2);assert.equal(a.frame,true);assert.equal(a.chosen,1);assert.equal(a.hist0,false);
  fixture.moveTo(0);fixture.moveTo(1);assert.equal(fixture.dates().frame,false);fixture.moveTo(2);assert.equal(fixture.dates().chosen,2);
 }
});

test('stock and macro chart navigation use workspace or inline historical view, never a new dialog',async()=>{
 const mod=source.replace(blobImport,mock)+'\nexport {extraPatches}';
 const {extraPatches}=await import('data:text/javascript;base64,'+Buffer.from(mod).toString('base64'));
 const groups=extraPatches(true),g=groups.find(g=>g.some(([f])=>f.startsWith('function workspace(n)')));
 const workspace=g.find(([f])=>f.startsWith('function workspace(n)'))[1];
 for (const isLive of [true,false]){
  const seen=[];
  const fn=Function('openFromMarket','drawStock','isLive',`
   const legacyContext=null,now=()=>isLive,intr=()=>isLive,mdFeed={latestDay:()=> '2026-12-31'};
   const state={kind:'b',bucket:''},st=()=>({id:null}),groups=[],qOf=()=>({k:'sh600000'}),tapeDB={classes:[]},activeOrigin=()=>null,document={querySelectorAll:()=>[]};
   let selectedMember,focusPoint;
   ${workspace}
   document.querySelectorAll('[data-member]').forEach(r=>r.classList.toggle('rselmem',+r.dataset.member===n))
   return drawStock()
   }
   return workspace
  `)((...a)=>seen.push(['workspace',a[0]]),()=>seen.push(['inline']),isLive);
  fn(1);assert.deepEqual(seen,isLive?[['workspace','sh600000']]:[['inline']]);
 }
 const markup=g.find(([f])=>f.includes('role="dialog" aria-label="个股日 K"'))[1];
 assert.match(markup,/role="region"/);assert.doesNotMatch(markup,/rkshade|aria-modal/);
 const macro=groups.find(g=>g.some(([f])=>f.startsWith('function popIndex(i,at=')))[0][1];
 const calls=[],bottom={scrollTop:120};
 const fn=Function('$','S','setTicker','view','pane',`let focus='',gdate='',until='2026-12-31';${macro};return popIndex`)(()=>bottom,i=>({i}),(...a)=>calls.push(['ticker',...a]),(...a)=>calls.push(['view',...a]),(...a)=>calls.push(['pane',...a]));
 fn(2,'2026-12-30');assert.deepEqual(calls,[['ticker',2,true],['view',false,true],['pane','chart']]);assert.equal(bottom.scrollTop,120);
});

test('lunch recovery accepts actual collection before the restart without widening other slots',async t=>{
 const {put,a}=await intrafixture(t);
 const later=(slot,time)=>{const q=sample(slot);q.capture_started=q.capture_finished=atCN(time);q.rows.forEach(r=>r.source_time=atCN(time));return q};
 assert.equal((await put(later('11:15','11:35'))).status,422);
 assert.equal((await put(later('11:30','13:00'))).status,422);
 const q=later('11:30','11:53');
 const res=await put(q);assert.equal(res.status,200);
 const item=(await res.json()).item;assert.equal(item.slot,'11:30');assert.equal(item.end,atCN('11:53'));
 assert.equal((await put(sample('11:15'))).status,409);
 const newer=await put(sample('13:15'));assert.equal(newer.status,200);
 assert.equal((await put(q)).status,409);
})
