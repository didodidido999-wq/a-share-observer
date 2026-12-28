"""Daily incremental MarketDesk release via existing administrator API.
Run from a reviewed private R6 package. Credentials through MD_ADMIN only.
Default: validate/plan. --publish commits verified changes; --prune requires a
fresh expected-current and a prior successful live user-facing verification.
"""
import argparse, json, os, re, subprocess, sys, tempfile, time
from pathlib import Path

def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--r6-dir',required=True,type=Path)
    ap.add_argument('--expect-current',required=True)
    ap.add_argument('--release',type=Path)
    mode=ap.add_mutually_exclusive_group()
    mode.add_argument('--publish',action='store_true')
    mode.add_argument('--prune',action='store_true')
    p=ap.parse_args()
    sys.path.insert(0,str(p.r6_dir.resolve()))
    import publish as lib
    class CurlClient(lib.Client):
        """HTTPS through the execution environment's standard network path."""
        def call(self,method,path,body=None,digest=None):
            lib.require(re.fullmatch(r'[A-Za-z0-9_./-]+',path) and '..' not in path,'Invalid API path')
            token=self._token
            lib.require(re.fullmatch(r'[A-Za-z0-9_-]+',token),'Invalid token')
            args=['curl','--silent','--show-error','--max-time','55','--max-filesize',str(lib.JSON_LIMIT+1),'--request',method,'--config','-','--write-out','\n%{http_code}']
            conf='url = "https://'+lib.HOST+lib.ROOT+path+'"\nheader = "Authorization: Bearer '+token+'"\nheader = "Accept: application/json"\nheader = "Cache-Control: no-store"\n'
            if digest:
                lib.require(re.fullmatch('[a-f0-9]{64}',digest),'Invalid digest')
                conf+='header = "Content-Type: application/octet-stream"\nheader = "X-Content-SHA256: '+digest+'"\n'
            elif body is not None: conf+='header = "Content-Type: application/json"\n'
            attempts=3 if method in ('GET','PUT') else 1
            with tempfile.TemporaryDirectory(prefix='md-http-') as work:
                if body is not None:
                    f=Path(work)/'body';f.write_bytes(body);args+=['--data-binary','@'+str(f)]
                for i in range(attempts):
                    res=subprocess.run(args,input=conf.encode(),capture_output=True)
                    raw,sep,code=res.stdout.rpartition(b'\n')
                    status=int(code) if sep and len(code)==3 and code.isdigit() else 0
                    if res.returncode==0 and status not in lib.RETRY:
                        lib.require(status==200,f'管理接口拒绝请求 HTTP {status}')
                        lib.require(len(raw)<=lib.JSON_LIMIT,'管理接口响应超限')
                        return lib.parse(raw)
                    if i+1<attempts:time.sleep(.5*2**i)
            raise lib.Transient('管理请求超时或服务暂时不可用')
    lib.check_release(p.expect_current)
    client=CurlClient(lib.credential())
    status=client.call('GET','status')
    lib.require(status.get('ok') is True and status.get('onDemand')==1 and status.get('reuseProtocol')==1,'增量维护接口未上线')
    lib.require(client.current()==p.expect_current,'线上版本变化，停止操作')
    if p.prune:
        total=0; deleted=0
        for _ in range(40):
            plan=client.call('GET','prune-plan')
            lib.require(plan.get('ok') is True and plan.get('current')==p.expect_current and isinstance(plan.get('keys'),list),'清理计划异常')
            # Only exact scoped data paths issued and signed by server; no arbitrary namespace keys.
            lib.require(all(isinstance(k,str) and re.fullmatch(r'(?:daily-v1/r[0-9]{8}-[a-f0-9]{12}|r[0-9]{8}-[a-f0-9]{12}/(?:manifest|index\.html|guide\.html|(?:quotes|cycle|brief|hot|snap|groups|recent|scan|actions)-\d{2}\.bin|k-\d{3}\.bin|macro-00\.bin))',k) for k in plan['keys']),'清理对象格式异常')
            if not plan['keys']:break
            result=client.call('POST','prune',lib.encode({'current':p.expect_current,'proof':plan['proof']}))
            lib.require(result.get('ok') is True and result.get('deleted')==len(plan['keys']),'清理回执异常')
            total+=result['bytes'];deleted+=result['deleted']
        else:raise lib.Stop('Reached cleanup batch limit; verify again later')
        lib.require(client.current()==p.expect_current,'清理后线上版本变化')
        print('Daily cleanup verified:',deleted,'objects;',total,'data bytes');return
    lib.require(p.release is not None,'需要本地已校验发行目录')
    desc=lib.verify(p.release)
    target,manifest=desc['release'],desc['manifest']
    lib.require(target[1:9]>=p.expect_current[1:9],'不能覆盖更晚行情')
    if target==p.expect_current:print('Already current; zero writes.');return
    old=client.call('GET','manifest')
    lib.require(old.get('ok') is True and old.get('release')==p.expect_current and isinstance(old.get('manifest'),dict),'无法读取当前发行清单')
    reuse=sorted(n for n,v in manifest.items() if old['manifest'].get(n)==v)
    changed={n:v for n,v in manifest.items() if n not in reuse}
    print('Reuse:',len(reuse),'objects;',sum(manifest[n]['size'] for n in reuse),'bytes.')
    print('Upload:',len(changed),'objects;',sum(v['size'] for v in changed.values()),'bytes.')
    if not p.publish:return
    lib.require(client.current()==p.expect_current,'线上版本变化，停止上传')
    options={'release':target,'previous':p.expect_current,'manifest':manifest,'macro':{'readers':'all','meta':desc['meta']},'daily':True,'reuse':reuse}
    options['receipts']=client.upload(p.release,target,changed)
    client.switch('activate',options)
if __name__=='__main__':
    try:main()
    except Exception as e:
        # Never print raw transport bodies, requests, tokens or stack traces.
        sys.exit('Daily publisher stopped: '+(str(e) if e.__class__.__name__ in ('Stop','Transient') else type(e).__name__))
