// Optional, run only on the publisher's private machine, Node 22+.
// node tools/md-first-band.mjs <private quotes.js> <private study-dir/firstBand.json>
// Never commit the input, output or a private release. No network, secrets or storage SDK.
import {readFileSync,writeFileSync,renameSync,rmSync} from 'node:fs';
import {resolve} from 'node:path';
import {runInNewContext} from 'node:vm';
import {createHash,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';

const [infile,outfile]=process.argv.slice(2);
assert(infile&&outfile&&resolve(infile)!==resolve(outfile)&&outfile.endsWith('.json'),'specify private input and output');
const program=readFileSync(new URL('../cloud-functions/api/md/[[default]].js',import.meta.url),'utf8');
const begin=program.indexOf('function needsFirst('),end=program.indexOf('// Read-through cache',begin);
assert(begin>0&&end>begin&&program.lastIndexOf('function needsFirst(')===begin,'handler layout changed');
// Only the trusted, version-controlled calculation is evaluated. Decode the input strictly as JSON.
const compute=runInNewContext(program.slice(begin,end)+'\nfirstBand.patch',{Buffer},{timeout:1000});
const data=readFileSync(infile),src=createHash('sha256').update(data).digest('hex'),s=data.toString().trim();
const prefix='window.SNAPSHOT=';
assert(s.startsWith(prefix)&&s.endsWith(';'));
const {D,S}=JSON.parse(s.slice(prefix.length,-1));
const keys=new Set(),rows={};let previous=0,extra=0;
assert(Array.isArray(D)&&D.length&&Array.isArray(S)&&S.length);
for(const q of S){
 assert(/^(sh6|sz0|sz3)\d{5}$/.test(q.k)&&!keys.has(q.k));
 keys.add(q.k);
 if(!q.why)previous++;
 const x=compute(q,D,q.raw);
 if(!x)continue;
 assert(q.why&&!q.b.length&&!q.w.length&&q.live&&(q.o==null||x.o===q.o));
 const b=x.b[0],first=x.w[0][2];
 assert(b[6]===x.w[0][0]&&b[4]==null&&b[0]<b[1]);
 if(!x.why){
  assert(first!=null&&first>=b[2]&&first+1<q.nbar&&x.v.age>=16);
  extra++
 }
 rows[q.k]=x;
}
const ordered=Object.fromEntries(Object.entries(rows).sort(([a],[b])=>a.localeCompare(b)));
const output=JSON.stringify({version:1,src,rows:ordered}),tmp=outfile+'.'+randomUUID();
try{
 writeFileSync(tmp,output,{mode:0o600,flag:'wx'});
 renameSync(tmp,outfile);
}finally{rmSync(tmp,{force:true})}
console.log(JSON.stringify({date:D.at(-1),src,stocks:S.length,supplements:Object.keys(rows).length,previous,extra,formed:previous+extra}));
