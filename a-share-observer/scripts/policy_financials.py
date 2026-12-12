"""Policy pool: collect actual consolidated statements, valuations and dated risk evidence.
Existing Hithink API credential is used only by update.client_get; never print it.
Financial data are provider extracts, not a certification of underlying filing review.
"""
import json, math, re
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from pathlib import Path
from collections import Counter
import update as api
import risk_data
import requests
from urllib.parse import urlencode

ROOT=Path(__file__).resolve().parents[1]
DATA=ROOT/'docs'/'data'
POLICY=DATA/'policy-opportunities.json'
MARKET=DATA/'policy-market.json'
OUT=DATA/'policy-financials.json'
DOC_FIN='https://fuyao.aicubes.cn/docs/api-reference/financials/'
DOC_VAL='https://fuyao.aicubes.cn/docs/api-reference/valuations/'
DOC_IND='https://fuyao.aicubes.cn/docs/api-reference/financial-indicators/'
F10_URL='https://datacenter.eastmoney.com/securities/api/data/v1/get'
F10_PAGE='https://data.eastmoney.com/stockdata/'
UNLOCK_URL='https://data.eastmoney.com/dxf/'
RISK_URL='https://data.eastmoney.com/executive/gdzjc.html'
KINDS={'income':('income-statements',('operating_income','operating_costs','operating_profit','net_profit','parent_holder_net_profit','basic_eps','research_and_development_expenses')),
       'balance':('balance-sheets',('assets_total','total_debt','holder_equity_total','cash','accounts_receivable','total_current_assets')),
       'cashflow':('cash-flow-statements',('act_cash_flow_net','pay_fixed_assets_etc_cash','invest_cash_flow_net','financing_cash_flow_net'))}
VALUES=('pe_ttm','pe_mrq','pb_mrq','ps_ttm','pcf_ttm')

def read(p,default=None):
    return json.loads(p.read_text(encoding='utf-8')) if p.exists() else default

def atomic(p,obj):
    t=p.with_suffix('.tmp')
    t.write_text(json.dumps(obj,ensure_ascii=False,allow_nan=False,separators=(',',':')),encoding='utf-8')
    t.replace(p)

def num(x):
    if isinstance(x,bool):return None
    try:
        x=float(x)
        return x if math.isfinite(x) else None
    except (TypeError,ValueError):return None

def day(ms):
    try:return api.trading_date(ms) if ms is not None else None
    except (ValueError,TypeError,OverflowError,OSError):return None

def divide(a,b):
    return a/b if a is not None and b is not None and b>0 else None

def yoy(a,b):
    return (a/b-1)*100 if a is not None and b is not None and b>0 else None

def chunks(values,n):
    return [values[i:i+n] for i in range(0,len(values),n)]

def safe(fn):
    try:return fn(),None
    except Exception as e:
        match=re.search(r'API业务代码 (\d+)',str(e))
        return None,('api_code_'+match.group(1)) if match else type(e).__name__

def statements(batch,kind,mode,asof):
    endpoint,fields=KINDS[kind]
    data=api.client_get('/api/a-share/financials/'+endpoint+'-batch',
           {'thscodes':','.join(batch),'period':mode,'limit':3 if mode=='annual' else 8})
    if not isinstance(data.get('item'),list):raise ValueError('bad statement schema')
    out={}
    for group in data['item']:
        symbol=group.get('thscode')
        if symbol not in batch or symbol in out or not isinstance(group.get('item'),list):
            raise ValueError('invalid statement identity')
        rows={}
        for x in group['item']:
            if x.get('thscode')!=symbol:raise ValueError('row identity mismatch')
            end,published=day(x.get('period_end_ms')),day(x.get('report_date_ms'))
            if not end or end>asof or not published or published>asof:continue
            if published<end:continue
            if mode=='annual' and not end.endswith('-12-31'):continue
            entry={'report_end':end,'provider_disclosure_date':published,'fiscal_period':x.get('fiscal_period'),'period_type':mode}
            entry.update({k:num(x.get(k)) for k in fields})
            if end in rows and rows[end]!=entry:raise ValueError('conflicting report version')
            rows[end]=entry
        out[symbol]=rows
    return out

def valuations(batch,asof):
    data=api.client_get('/api/a-share/valuations/snapshot',{'thscodes':','.join(batch)})
    stamp=day(data.get('timestamp'))
    if not isinstance(data.get('item'),list):raise ValueError('bad valuation schema')
    if stamp and stamp>asof:raise ValueError('future valuation metadata')
    out={}
    for x in data['item']:
        sym=x.get('thscode')
        if sym not in batch or sym in out:raise ValueError('valuation identity mismatch')
        out[sym]={**{k:num(x.get(k)) for k in VALUES},'batch_latest_metadata_date':stamp,
                  'as_of_semantics':'maximum upstream metadata date; individual indicator dates unavailable'}
    return out

def indicators(symbol,period,asof):
    report=period[:4]+'-'+str(int(period[5:7])//3)
    data=api.client_get('/api/a-share/financials/indicators',{'thscode':symbol,'report':report},attempts=1)
    if data.get('thscode')!=symbol or data.get('report')!=report:raise ValueError('indicator identity mismatch')
    rows={}
    for group in data.get('abilities',[]):
        for x in group.get('indicators',[]):
            rows[x['index_id']]=num(x.get('value'))
    return {'report_end':period,'values':rows}

def supplemental_f10(symbol,ends,asof):
    params={'reportName':'RPT_F10_FINANCE_MAINFINADATA','columns':'ALL',
            'filter':'(SECUCODE="'+symbol+'")','pageNumber':1,'pageSize':20,
            'sortColumns':'REPORT_DATE','sortTypes':-1,'source':'HSF10','client':'PC'}
    url=F10_URL+'?'+urlencode(params)
    response=requests.get(F10_URL,params=params,headers={'User-Agent':'a-share-observer/1.0'},timeout=(8,15))
    response.raise_for_status()
    payload=response.json()
    result=payload.get('result') or {}
    if not isinstance(result.get('data'),list):raise ValueError('no F10 results')
    out={}
    for x in result['data']:
        if x.get('SECUCODE')!=symbol:continue
        end=str(x.get('REPORT_DATE') or '')[:10]; notice=str(x.get('NOTICE_DATE') or '')[:10]
        if end not in ends or not re.fullmatch(r'\d{4}-\d{2}-\d{2}',notice) or not end<=notice<=asof:continue
        record={'report_end':end,'provider_disclosure_date':notice,
            'recurring_profit':num(x.get('KCFJCXSYJLR')),'parent_net_profit':num(x.get('PARENTNETPROFIT')),
            'roe_pct':num(x.get('ROEJQ')),'gross_margin_pct':num(x.get('XSMLL')),
            'net_margin_pct':num(x.get('XSJLL')),'debt_to_assets_pct':num(x.get('ZCFZL')),
            'revenue_yoy_pct':num(x.get('TOTALOPERATEREVETZ')),'parent_profit_yoy_pct':num(x.get('PARENTNETPROFITTZ')),
            'source':url}
        if end not in out or notice>out[end]['provider_disclosure_date']:out[end]=record
    return out

def combine(parts,symbol,mode,ends):
    result={}
    for end in ends:
        row={'report_end':end}
        for kind in KINDS:
            item=parts.get((kind,mode),{}).get(symbol,{}).get(end)
            row[kind]=item
        result[end]=row
    return result

def financial_facts(years,current,prior,indicator):
    i=current.get('income') or {}; b=current.get('balance') or {}; c=current.get('cashflow') or {}
    prev=prior.get('income') or {}
    p=i.get('parent_holder_net_profit'); revenue=i.get('operating_income'); cf=c.get('act_cash_flow_net'); capex=c.get('pay_fixed_assets_etc_cash')
    iv=(indicator or {}).get('values',{})
    return {'revenue':revenue,'parent_net_profit':p,'net_profit':i.get('net_profit'),'operating_cashflow':cf,
            'free_cashflow_proxy':cf-capex if cf is not None and capex is not None else None,
            'debt_to_assets_pct':100*divide(b.get('total_debt'),b.get('assets_total')) if divide(b.get('total_debt'),b.get('assets_total')) is not None else None,
            'revenue_yoy_pct':iv.get('operating_income_yoy_growth_ratio') if iv.get('operating_income_yoy_growth_ratio') is not None else yoy(revenue,prev.get('operating_income')),
            'parent_profit_yoy_pct':yoy(p,prev.get('parent_holder_net_profit')),
            'gross_margin_pct':iv.get('sale_gross_margin'),
            'roe_pct':iv.get('index_weighted_avg_roe'),
            'recurring_roe_pct':iv.get('index_deduct_weighted_avg_roe'),
            'operating_cashflow_to_parent_profit':divide(cf,p),
            'recurring_profit':None,'annual_positive_profit_years':sum((num((x.get('income') or {}).get('parent_holder_net_profit')) or 0)>0 for x in years.values()),
            'annual_positive_cashflow_years':sum((num((x.get('cashflow') or {}).get('act_cash_flow_net')) or 0)>0 for x in years.values()),
            'annual_complete_count':sum(all(x.get(k) is not None for k in KINDS) for x in years.values())}

def gather_unlock(asof,codes):
    end=(date.fromisoformat(asof)+timedelta(days=45)).isoformat()
    records=risk_data.fetch_report('RPT_LIFT_STAGE','FREE_DATE',f"(FREE_DATE>='{asof}')(FREE_DATE<='{end}')",500,12)
    if not isinstance(records,list):raise ValueError('invalid unlock schema')
    out={c:[] for c in codes}
    for row in records:
        c=str(row.get('SECURITY_CODE') or '')
        d=str(row.get('FREE_DATE') or '')[:10]
        if c in out and asof<=d<=end:
            out[c].append({'date':d,'type':row.get('FREE_SHARES_TYPE'),'shares_10k':num(row.get('CURRENT_FREE_SHARES')),
                           'total_share_ratio_raw':num(row.get('TOTAL_RATIO')),'float_share_ratio_raw':num(row.get('FREE_RATIO')),
                           'source':UNLOCK_URL})
    return out

def industry_facts(market_date,symbols):
    history=read(DATA/'history'/(market_date+'.json'),{})
    dashboard=read(DATA/'dashboard.json',{})
    days=read(DATA/'dates.json',{}).get('dates',[])
    days=[d for d in days if d<=market_date]
    if len(days)<6:return {}
    start=days[-6]
    members_date=history.get('quality_manifest',{}).get('sector_members',{}).get('membership_observed_date')
    if not members_date or members_date>market_date:return {}
    member_index=read(DATA/'sector-member-index'/(members_date+'.json'),{})
    if member_index.get('observed_date')!=members_date or member_index.get('status')!='complete':return {}
    ind={s['code']:s for s in dashboard.get('sectors',[]) if s.get('tag')=='industry'}
    current={s['code']:s for s in history.get('sectors',[]) if s.get('tag')=='industry'}
    possible={}
    syms=set(symbols)
    for sc,m in member_index.get('members',{}).items():
        if sc not in ind or not isinstance(m,dict):continue
        for sym in syms.intersection(m):
            possible.setdefault(sym,[]).append((len(m),sc))
    out={}
    for sym,choices in possible.items():
        _,sc=min(choices)
        s=ind[sc]; pts={x['date']:x for x in s.get('points',[])}
        a,b=(num(pts.get(x,{}).get('close')) for x in (start,market_date))
        out[sym]={'industry_code':sc,'industry_name':s['name'],'member_date':members_date,'market_date':market_date,
                  'pct_5d':yoy(b,a),'pct_1d':num(current.get(sc,{}).get('pct')),
                  'up_ratio_pct':num(current.get(sc,{}).get('member_up_ratio')),
                  'source':'data/sector-member-index/'+members_date+'.json; data/history/'+market_date+'.json'}
    return out

def risk_facts(symbol,asof,market_date,unlock,unlock_error):
    obj=read(DATA/'risk-stocks'/(symbol+'.json'),{})
    observations=[x for x in obj.get('observations',[]) if x.get('date','9999')<=market_date]
    newest=observations[-1] if observations else {}
    values={x.get('id'):x.get('value') for x in newest.get('checks',[])}
    cutoff=(date.fromisoformat(asof)-timedelta(days=30)).isoformat()
    events=[{k:x.get(k) for k in ('date','type','title','direction','shares_10k','source_url','event_date')}
            for x in obj.get('events',[]) if cutoff<=x.get('date','')<=asof]
    return {'margin_date':newest.get('date'),'margin_balance_100m':num(values.get('financing_balance')),
            'margin_net_5d_10k':num(values.get('financing_net_5d')),'margin_float_cap_pct':num(values.get('financing_ratio')),
            'recent_disclosed_events':events,'events_coverage':obj.get('events_coverage'),
            'upcoming_unlocks':unlock,'unlock_error':unlock_error,'risk_source':RISK_URL,
            'note':'已接入风险源是部分披露，不代表已穷尽减持计划、监管、信用风险。'}

def financial_candidate_symbols(codes, market, expected):
    """Resolve finance identities without pretending a missing trade is a price."""
    if market.get('market_as_of')!=expected:
        raise ValueError('stale policy quote data')
    if not codes or len(codes)!=len(set(codes)):
        raise ValueError('empty or duplicate policy candidate')
    records=market['stocks']
    by_code={r['code']:r for r in records}
    if len(by_code)!=len(records) or set(codes)!=set(by_code):
        raise ValueError('policy market candidate rows mismatch')
    absent_fields=('date','close','open','high','low','volume','turnover_100m','pct_1d','pct_5d','volume_ratio_5d')
    symbols=[]
    observed=0
    for code in codes:
        r=by_code[code]
        sym=r.get('symbol')
        if not isinstance(sym,str) or not re.fullmatch(r'\d{6}\.(SH|SZ|BJ)',sym) or sym[:6]!=code:
            raise ValueError('invalid or ambiguous policy symbol')
        status=r.get('status')
        close=num(r.get('close'))
        if status=='observed' and r.get('date')==expected and close is not None and close>0:
            observed+=1
        elif not (status=='no_target_bar_not_equal_to_suspension' and all(r.get(k) is None for k in absent_fields)):
            raise ValueError('invalid policy quote status or date')
        symbols.append(sym)
    if observed<math.ceil(len(codes)*.85):
        raise ValueError('policy quote coverage below 85%; keep previous screen')
    return symbols


def main():
    now=datetime.now(api.TZ);asof=now.date().isoformat()
    policy=read(POLICY); market=read(MARKET)
    expected=read(DATA/'dates.json')['latest']
    candidates=[s for s in policy['stocks'] if s.get('state')!='archived']
    codes=[s['code'] for s in candidates]
    syms=financial_candidate_symbols(codes,market,expected)
    prev=read(OUT,{})
    report_year=date.fromisoformat(expected).year
    year_ends=[f'{year}-12-31' for year in range(report_year-3,report_year)]
    qend=f'{report_year}-09-30'
    # latest available closed scheduled report quarter: Oct-Nov-Dec Q3, earlier use prior quarter/annual.
    month=date.fromisoformat(expected).month
    if month<5:qend=f'{report_year-1}-12-31'
    elif month<9:qend=f'{report_year}-03-31'
    elif month<11:qend=f'{report_year}-06-30'
    prior_q=str(int(qend[:4])-1)+qend[4:]
    parts={}; errors={}
    jobs=[(kind,mode,batch) for kind in KINDS for mode in ('annual','quarterly') for batch in chunks(syms,10)]
    def worker(job):
        kind,mode,batch=job
        out,err=safe(lambda:statements(batch,kind,mode,asof))
        return job,out,err
    with ThreadPoolExecutor(max_workers=3) as pool:
        for (kind,mode,batch),out,err in pool.map(worker,jobs):
            if err:
                for sym in batch:errors.setdefault(sym,[]).append(kind+'/'+mode+':'+err)
            else:
                parts.setdefault((kind,mode),{}).update(out)
    vals={}
    for batch in chunks(syms,100):
        out,err=safe(lambda:valuations(batch,asof))
        if err:
            for sym in batch:errors.setdefault(sym,[]).append('valuation:'+err)
        else:vals.update(out)
    # Supplement directly reported recurring profit (never infer it from ROE).
    # If the supplementary provider fails, use documented Hithink indicators
    # for the latest period and explicitly leave recurring profit amount missing.
    supplements={}; inds={}
    def get_supp(sym):
        out,err=safe(lambda:supplemental_f10(sym,set(year_ends+[qend,prior_q]),asof))
        return sym,out,err
    with ThreadPoolExecutor(max_workers=4) as pool:
        for sym,out,err in pool.map(get_supp,syms):
            if err:errors.setdefault(sym,[]).append('f10:'+err)
            if out:supplements[sym]=out
    missing=[sym for sym in syms if qend not in supplements.get(sym,{}) or supplements[sym][qend].get('roe_pct') is None]
    def get_ind(sym):
        if not parts.get(('income','quarterly'),{}).get(sym,{}).get(qend):return sym,None,'report_missing'
        out,err=safe(lambda:indicators(sym,qend,asof))
        return sym,out,err
    with ThreadPoolExecutor(max_workers=3) as pool:
        for sym,out,err in pool.map(get_ind,missing):
            if err:errors.setdefault(sym,[]).append('indicator:'+err)
            if out:inds[sym]=out
    unlocked,unlock_error=safe(lambda:gather_unlock(asof,codes))
    industry=industry_facts(expected,syms)
    rows=[]
    for s,sym in zip(candidates,syms):
        annual=combine(parts,sym,'annual',year_ends)
        quarter=combine(parts,sym,'quarterly',[qend,prior_q])
        current=quarter[qend]; prior=quarter[prior_q]
        ind=inds.get(sym); val=vals.get(sym)
        facts=financial_facts(annual,current,prior,ind)
        supplemental=supplements.get(sym,{})
        for end,record in annual.items():record['supplemental_f10']=supplemental.get(end)
        current['supplemental_f10']=supplemental.get(qend)
        prior['supplemental_f10']=supplemental.get(prior_q)
        sf=supplemental.get(qend,{})
        sp=supplemental.get(prior_q,{})
        for k in ('roe_pct','gross_margin_pct','revenue_yoy_pct','parent_profit_yoy_pct','debt_to_assets_pct'):
            if facts.get(k) is None and sf.get(k) is not None:facts[k]=sf[k]
        facts['recurring_profit']=sf.get('recurring_profit')
        facts['recurring_profit_yoy_pct']=yoy(sf.get('recurring_profit'),sp.get('recurring_profit'))
        facts['annual_positive_recurring_profit_years']=sum((num((x.get('supplemental_f10') or {}).get('recurring_profit')) or 0)>0 for x in annual.values())
        facts['annual_recurring_profit_count']=sum((x.get('supplemental_f10') or {}).get('recurring_profit') is not None for x in annual.values())
        sec=s.get('screening',{}).get('secondary_financial_snapshot',{})
        # Existing secondary data remain secondary. Do not treat historical snapshots as new report verification.
        recurring_yoy=sec.get('financials',{}).get('recurring_profit_yoy_pct') if sec.get('report_as_of')==qend else None
        risk=risk_facts(sym,asof,expected,(unlocked or {}).get(s['code']) if unlocked is not None else None,unlock_error)
        rows.append({'code':s['code'],'symbol':sym,'name':s['name'],'annual_reports':annual,'latest_report':current,
          'prior_same_period':prior,'indicators':ind,'valuation':val,'financial_facts':facts,
          'recurring_profit_yoy_secondary':recurring_yoy,'industry':industry.get(sym),'risk':risk,'errors':errors.get(sym,[]),
          'sources':[DOC_FIN,DOC_VAL,DOC_IND,UNLOCK_URL,RISK_URL]+[z['source'] for z in supplemental.values()]})
    n=len(rows)
    cov={'candidate_count':n,'annual_three_tables_three_years':sum(x['financial_facts']['annual_complete_count']==3 for x in rows),
        'latest_three_tables':sum(all(x['latest_report'].get(k) is not None for k in KINDS) for x in rows),
        'latest_financial_indicators':sum(x['financial_facts'].get('roe_pct') is not None for x in rows),
        'valuation_snapshot':sum(any(num((x['valuation'] or {}).get(k)) is not None for k in VALUES) for x in rows),
        'industry_membership':sum(x['industry'] is not None for x in rows),
        'margin_on_latest_day':sum(x['risk']['margin_date']==expected for x in rows),
        'risk_event_source_coverage':sum(x['risk'].get('events_coverage') is not None for x in rows),
        'unlock_calendar_query_ok':unlock_error is None,'recurring_profit_amount_verified':sum(x['financial_facts'].get('recurring_profit') is not None for x in rows),'three_year_recurring_profit_count':sum(x['financial_facts'].get('annual_recurring_profit_count')==3 for x in rows),
        'official_report_review_count':0}
    if cov['latest_three_tables']==0 and cov['valuation_snapshot']==0:
        raise RuntimeError('No verified financial statements or valuations; preserve previous snapshot')
    result={'schema_version':1,'generated_at':now.isoformat(),'market_as_of':expected,'financial_report_target':qend,
            'source':'Hithink documented consolidated statement/indicator/valuation APIs; Eastmoney public risk mirror',
            'coverage':cov,'stocks':rows,'limitations':['API financial extracts are not a review of original filings','Recurring net-profit amount from explicitly dated Eastmoney F10 fields only; missing is null; not original filing review','Valuation batch timestamp is not each stock valuation timestamp','Unlock list and disclosed trade records do not exhaust future supply risk','No ranking by financial data alone; policy and actual company facts remain separate.']}
    atomic(OUT,result)
    print(json.dumps({'market_as_of':expected,'coverage':cov,'error_counts':dict(Counter(y for x in rows for y in x['errors']))},ensure_ascii=False))

if __name__=='__main__':main()
