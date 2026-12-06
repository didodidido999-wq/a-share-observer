"""Collect all policy candidate OHLC from the existing hithink all-market daily API.
Never write API keys or temporary signed URLs; this file does not rank stocks.
"""
from __future__ import annotations
import json, math, re
from datetime import datetime, date, timedelta
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
DATA=ROOT/'docs'/'data'
POLICY=DATA/'policy-opportunities.json'
OUTPUT=DATA/'policy-market.json'
CODE=re.compile(r'^[0-9]{6}$')
SYMBOL=re.compile(r'^[0-9]{6}\.(SH|SZ|BJ)$')

def number(v):
    try:
        if v is None:return None
        x=float(v)
        return x if math.isfinite(x) else None
    except (TypeError,ValueError):return None

def build(policy,frame,target,generated_at):
    stocks=[s for s in policy['stocks'] if s.get('state')!='archived']
    codes=[str(s['code']) for s in stocks]
    if len(codes)!=len(set(codes)) or not all(CODE.fullmatch(c) for c in codes):
        raise ValueError('Policy codes must be unique six-digit strings')
    required={'thscode','date','open_price','high_price','low_price','close_price','volume','turnover'}
    if not required.issubset(frame.columns):raise ValueError('Market API schema incomplete')
    prices=frame[frame.thscode.astype(str).str.match(SYMBOL.pattern,na=False)].copy()
    if prices.empty:raise ValueError('No A-share prices')
    if prices.duplicated(['thscode','date']).any():raise ValueError('Duplicate dated quotes')
    days=sorted(prices['date'].unique())
    if days[-1]!=target:raise ValueError(f'Market date mismatch: expected {target}, found {days[-1]}')
    market_count=int((prices.date==target).sum())
    if market_count<3500:raise ValueError(f'Incomplete full-market snapshot: {market_count}')
    prev=days[-2] if len(days)>=2 else None
    base5=days[-6] if len(days)>=6 else None
    prior=days[-6:-1]
    selected=set(codes)
    by_code={}
    for sym,group in prices[prices.thscode.str[:6].isin(selected)].groupby('thscode'):
        if SYMBOL.fullmatch(sym):
            by_code.setdefault(sym[:6],[]).append((sym,{str(r['date']):r for _,r in group.iterrows()}))
    rows=[]
    coverage={'candidate_count':len(stocks),'latest_close':0,'one_day_return':0,'five_day_return':0,
              'volume_ratio':0,'no_target_bar':0,'ambiguous_code':0,'upstream_market_stocks':market_count}
    for stock in stocks:
        code=stock['code']
        entry={'code':code,'name':stock['name'],'status':'no_target_bar_not_equal_to_suspension',
               'symbol':None,'date':None,'close':None,'open':None,'high':None,'low':None,
               'volume':None,'turnover_100m':None,'pct_1d':None,'pct_5d':None,'volume_ratio_5d':None}
        matches=by_code.get(code,[])
        if len(matches)>1:
            entry['status']='ambiguous_symbol'
            coverage['ambiguous_code']+=1
        elif len(matches)==1:
            sym,bars=matches[0]
            entry['symbol']=sym
            cur=bars.get(target)
            close=number(cur['close_price']) if cur is not None else None
            if close is not None and close>0:
                entry['status']='observed'
                entry['date']=target
                entry['close']=round(close,4)
                for field,name in [('open_price','open'),('high_price','high'),('low_price','low'),('volume','volume')]:
                    entry[name]=number(cur[field])
                turn=number(cur['turnover'])
                entry['turnover_100m']=round(turn/1e8,4) if turn is not None and turn>=0 else None
                coverage['latest_close']+=1
                if prev in bars:
                    earlier=number(bars[prev]['close_price'])
                    if earlier and earlier>0:
                        entry['pct_1d']=round((close/earlier-1)*100,4)
                        coverage['one_day_return']+=1
                if base5 in bars:
                    earlier=number(bars[base5]['close_price'])
                    if earlier and earlier>0:
                        entry['pct_5d']=round((close/earlier-1)*100,4)
                        coverage['five_day_return']+=1
                if len(prior)==5 and all(d in bars for d in prior):
                    values=[number(bars[d]['turnover']) for d in prior]
                    if turn is not None and turn>=0 and all(v is not None and v>=0 for v in values) and sum(values)>0:
                        entry['volume_ratio_5d']=round(turn/(sum(values)/5),4)
                        coverage['volume_ratio']+=1
        if entry['status']=='no_target_bar_not_equal_to_suspension':
            coverage['no_target_bar']+=1
        rows.append(entry)
    if coverage['latest_close']<max(1,math.ceil(len(stocks)*.85)):
        raise ValueError(f'Policy quote coverage insufficient: {coverage["latest_close"]}/{len(stocks)}; old data preserved')
    return {'schema_version':1,'market_as_of':target,'generated_at':generated_at,
            'source':'hithink-finance full-market daily-k-10d Parquet',
            'method':'Dated closing bars only, previous exchange session and five-session return; no forward fill, trade inference or research ranking.',
            'coverage':coverage,'stocks':rows}

def main():
    import history
    import update as api
    from closed_market import resolve_target
    now=datetime.now(api.TZ)
    target=resolve_target(now)
    policy=json.loads(POLICY.read_text(encoding='utf-8'))
    prices=history.fetch_parquet('10d',date.fromisoformat(target)-timedelta(days=16),date.fromisoformat(target))
    result=build(policy,prices,target,now.isoformat())
    OUTPUT.parent.mkdir(parents=True,exist_ok=True)
    temp=OUTPUT.with_suffix('.json.tmp')
    temp.write_text(json.dumps(result,ensure_ascii=False,separators=(',',':'),allow_nan=False),encoding='utf-8')
    temp.replace(OUTPUT)
    print(json.dumps({'market_as_of':target,'coverage':result['coverage']},ensure_ascii=False))

if __name__=='__main__':main()
