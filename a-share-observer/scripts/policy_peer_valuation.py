"""Complete industry valuation benchmarks for the policy cohort.
Use observed industry membership, not a thin sample of the policy shortlist.
No changes to the source industry, market or risk files.
"""
from datetime import date,datetime,timedelta
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from statistics import median
from policy_financials import DATA,OUT,read,atomic,safe,valuations,num,chunks

def financial(name):
    return any(x in (name or '') for x in ('银行','证券','券商','保险','多元金融','城商行','农商行'))

def peer_record(code,name,members,values,metric,observed,asof):
    syms=set(members); rows=[values[s] for s in syms if s in values]
    cutoff=(date.fromisoformat(asof)-timedelta(days=7)).isoformat()
    usable=[v for v in rows if v.get('batch_latest_metadata_date') and cutoff<=v['batch_latest_metadata_date']<=asof and num(v.get(metric)) is not None]
    positive=[num(v[metric]) for v in usable if num(v[metric])>0]
    stamps=sorted({v['batch_latest_metadata_date'] for v in usable})
    complete=len(usable)/len(syms) if syms else 0
    return {'industry_code':code,'industry_name':name,'membership_date':observed,'metric':metric,
            'members_total':len(syms),'returned_metric_count':len(usable),'positive_count':len(positive),
            'negative_or_zero_count':len(usable)-len(positive),
            'coverage_pct':round(complete*100,2),'median':median(positive) if len(positive)>=3 and complete>=.8 else None,
            'metadata_date_min':stamps[0] if stamps else None,'metadata_date_max':stamps[-1] if stamps else None,
            'method':'Median of positive observed values from actual industry membership; batch metadata dates, not per-stock times.'}

def main():
    import update as api
    asof=datetime.now(api.TZ).date().isoformat()
    f=read(OUT); current=f['market_as_of']
    if not f or not f.get('stocks'):raise ValueError('financial snapshot missing')
    history=read(DATA/'history'/(current+'.json'),{})
    observed=history.get('quality_manifest',{}).get('sector_members',{}).get('membership_observed_date')
    if not observed or observed>current:raise ValueError('industry snapshot unavailable')
    idx=read(DATA/'sector-member-index'/(observed+'.json'),{})
    if idx.get('observed_date')!=observed or idx.get('status')!='complete':raise ValueError('industry snapshot invalid')
    valid={r['code']:r['name'] for r in history.get('sectors',[]) if r.get('tag')=='industry'}
    members={c:set(m) for c,m in idx.get('members',{}).items() if c in valid and isinstance(m,dict)}
    choices={}
    targets=set()
    for row in f['stocks']:
        sym=row['symbol']; ind=row.get('industry') or {}; fine=ind.get('industry_code')
        if fine not in members or sym not in members[fine]:
            choices[sym]=[]; continue
        orig=members[fine]
        # Only real superset industries of the chosen fine sector; never invent a hierarchy.
        alt=sorted((len(m),c) for c,m in members.items() if orig<=m and financial(valid[c])==financial(ind.get('industry_name')))
        selected=[fine]+[c for _,c in alt if c!=fine]
        choices[sym]=selected
        for c in selected:targets.update(members[c])
    values={}; failures=[]
    batches=chunks(sorted(targets),100)
    def work(batch):
        res,err=safe(lambda:valuations(batch,asof))
        return batch,res,err
    with ThreadPoolExecutor(max_workers=3) as pool:
        for batch,res,err in pool.map(work,batches):
            if err:failures.append({'count':len(batch),'error':err})
            else:values.update(res)
    stats={}
    for row in f['stocks']:
        sym=row['symbol']; ind=row.get('industry') or {}
        metric='pb_mrq' if financial(ind.get('industry_name')) else 'pe_ttm'
        options=[]
        for c in choices.get(sym,[]):
            k=(c,metric)
            if k not in stats:stats[k]=peer_record(c,valid[c],members[c],values,metric,observed,asof)
            options.append(stats[k])
        good=next((p for p in options if p['median'] is not None),None)
        row['industry_peer_valuation']=good or (options[0] if options else None)
    coverage=f['coverage']
    coverage['industry_peer_median_available']=sum((x.get('industry_peer_valuation') or {}).get('median') is not None for x in f['stocks'])
    coverage['industry_peer_symbols_requested']=len(targets)
    coverage['industry_peer_symbols_returned']=len(values)
    f['peer_valuation_checked_at']=datetime.now(api.TZ).isoformat()
    f['peer_valuation_failures']=failures
    f['peer_valuation_method']='Positive PE TTM or PB MRQ from real fine industry members, fallback only to an actual same-type superset; no estimate on insufficient coverage.'
    atomic(OUT,f)
    print({'industry_peer_median_available':coverage['industry_peer_median_available'],'targets':len(targets),'returned':len(values),'failed_batches':len(failures)})

if __name__=='__main__':main()
