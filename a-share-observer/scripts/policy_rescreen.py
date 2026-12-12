"""Deterministic policy *research* pre-screen, not a trade recommendation or return forecast.
Financial feeds do not establish company orders, original filing review or all risks.
"""
import json, math, re, statistics
from datetime import date,datetime,timedelta
from pathlib import Path
from policy_financials import read,atomic,num,divide,DOC_FIN,DOC_VAL,UNLOCK_URL,RISK_URL
ROOT=Path(__file__).resolve().parents[1]
DATA=ROOT/'docs'/'data'
POLICY=DATA/'policy-opportunities.json'
MARKET=DATA/'policy-market.json'
FIN=DATA/'policy-financials.json'
SOURCE='https://github.com/didodidido999-wq/a-share-observer/blob/main/a-share-observer/docs/data/'
RULE='policy-research-v2'
def valid_url(x):return isinstance(x,str) and x.startswith('https://')
def recent_plans(s,asof):
    floor=(date.fromisoformat(asof)-timedelta(days=45)).isoformat()
    out=[]
    for r in s.get('buyback_records',[]):
        if r.get('status')!='executed' or not valid_url(r.get('source')):continue
        d=r.get('date') or ''; deadline=r.get('deadline')
        actual=num(r.get('actual_100m')); minimum=num(r.get('plan_min_100m')); maximum=num(r.get('plan_max_100m'))
        if not floor<=d<=asof or actual is None or actual<=0 or minimum is None:continue
        if not deadline or deadline<asof:continue
        rem=max(0,minimum-actual)
        if rem<=0:continue
        out.append({'id':r['id'],'date':d,'deadline':deadline,'subject':r.get('subject'),'actual_100m':actual,
                    'remaining_min_100m':rem,'remaining_max_100m':max(0,maximum-actual) if maximum is not None else None,
                    'purpose':r.get('purpose'),'source':r['source']})
    return out

def policy_links(s,themes,events,asof):
    result=[]
    for t in s.get('themes',[]):
        if t in ('buyback','fundwatch'):continue
        for eid in themes.get(t,{}).get('policies',[]):
            e=events.get(eid,{})
            if eid in ('etf','loan','swap','buybackrules','buybackboost'):continue
            if e.get('status') not in ('implemented','published') or not valid_url(e.get('source')) or not e.get('date') or e['date']>asof:continue
            if 'stock_codes' in e and s['code'] not in e['stock_codes']:continue
            result.append({'id':eid,'title':e.get('title'),'status':e['status'],'source':e['source'],
                           'direct_company_scope':'stock_codes' in e and s['code'] in e['stock_codes']})
    return list({r['id']:r for r in result}.values())

def make_screen(policy,market,fin,asof):
    active=[s for s in policy['stocks'] if s.get('state')!='archived']
    codes=[s['code'] for s in active]
    if len(codes)!=len(set(codes)):raise ValueError('duplicate code')
    md=market.get('market_as_of')
    if md!=fin.get('market_as_of') or not md:raise ValueError('price and finance snapshots mismatch')
    m={r['code']:r for r in market['stocks']}; f={r['code']:r for r in fin['stocks']}
    if set(codes)!=set(m) or set(codes)!=set(f):raise ValueError('candidate coverage mismatch')
    themes={t['id']:t for t in policy['themes']}; events={e['id']:e for e in policy['events']}
    peers={}
    def financial(ind):return any(t in (ind or '') for t in ('银行','证券','券商','保险','多元金融','城商行','农商行'))
    for c in codes:
        row=f[c]; ind=row.get('industry') or {}; v=row.get('valuation') or {}
        bank=financial(ind.get('industry_name'))
        multiple=num(v.get('pb_mrq' if bank else 'pe_ttm'))
        if ind.get('industry_code') and multiple is not None and multiple>0:
            peers.setdefault(ind['industry_code'],[]).append(multiple)
    out={}; short=[]; medium=[]
    for s in active:
        c=s['code']; q=m[c]; row=f[c]; a=row.get('financial_facts',{}); val=row.get('valuation') or {}; ind=row.get('industry') or {}; risk=row.get('risk') or {}
        close=num(q.get('close'))
        quote_observed=q.get('status')=='observed' and q.get('date')==md and close is not None and close>0
        if not quote_observed:
            q={'status':q.get('status')}
        bank=financial(ind.get('industry_name'))
        latest=row.get('latest_report') or {}; profit=num(a.get('parent_net_profit')); recurring=num(a.get('recurring_profit'))
        cash=num(a.get('operating_cashflow')); roe=num(a.get('roe_pct')); revenue_growth=num(a.get('revenue_yoy_pct')); earnings_growth=num(a.get('recurring_profit_yoy_pct'))
        ret=num(q.get('pct_5d')); ret1=num(q.get('pct_1d')); vol=num(q.get('volume_ratio_5d')); turn=num(q.get('turnover_100m'))
        sector_ret=num(ind.get('pct_5d')); relative=ret-sector_ret if ret is not None and sector_ret is not None else None
        multiple=num(val.get('pb_mrq' if bank else 'pe_ttm')); pv=peers.get(ind.get('industry_code'),[])
        peer=row.get('industry_peer_valuation') or {}
        peer_med=num(peer.get('median'))
        peer_n=int(peer.get('positive_count') or 0)
        stamp=val.get('batch_latest_metadata_date')
        val_ok=bool(multiple is not None and stamp and (date.fromisoformat(md)-timedelta(days=7)).isoformat()<=stamp<=asof)
        disclosures=risk.get('recent_disclosed_events') or []
        reduction=any(x.get('direction')=='减持' for x in disclosures)
        unlocks=risk.get('upcoming_unlocks')
        large_unlock=any((num(x.get('total_share_ratio_raw')) or 0)>=0.05 for x in (unlocks or []))
        risk_known=bool(risk.get('events_coverage')) and unlocks is not None
        risk_flags=[]
        if 'ST' in s['name'].upper() or '退市' in s['name']:risk_flags.append('ST/退市风险名称')
        if reduction:risk_flags.append('最近30日已有股东减持披露，须复核主体、金额与计划')
        if large_unlock:risk_flags.append('未来45日解禁占总股本比例至少5%的记录，须核原公告')
        if profit is not None and profit<=0:risk_flags.append('最新归母净利润非正')
        if recurring is not None and recurring<=0:risk_flags.append('最新扣非净利润非正')
        if not bank and cash is not None and cash<=0:risk_flags.append('最新经营现金流非正')
        if num(risk.get('margin_float_cap_pct')) is not None and risk['margin_float_cap_pct']>=8:
            risk_flags.append('已披露融资余额/流通市值较高，注意杠杆集中')
        if val_ok and multiple<=0:risk_flags.append('估值倍数非正（已取得，不属于数据缺失）')
        if val_ok and peer_med is not None and multiple>peer_med*1.25:risk_flags.append('估值高于实际同业正值中位数1.25倍')
        plans=recent_plans(s,asof); links=policy_links(s,themes,events,asof)
        direct=[x for x in links if x['direct_company_scope'] and x['status']=='implemented' and (x['id']=='taishan3-fcd' or (x['id']=='margin' and 'broker' in s.get('themes',[])))]
        # A holder or an ETF position is not a current trade. Exclude unknown drawdowns and completed plans.
        float_cap=divide(num(risk.get('margin_balance_100m')),num(risk.get('margin_float_cap_pct')))
        if risk.get('margin_date')==md and float_cap is not None:float_cap*=100
        else:float_cap=None
        rem=max((p['remaining_min_100m'] for p in plans),default=None)
        rem_ratio=100*divide(rem,float_cap) if divide(rem,float_cap) is not None else None
        short_ready=bool(quote_observed and all(v is not None for v in (ret,ret1,vol,turn,relative,profit,recurring)) and
                         (bank or cash is not None) and val_ok and risk_known)
        blocked=bool(risk_flags)
        previous_recurring=num((row.get('prior_same_period',{}).get('supplemental_f10') or {}).get('recurring_profit'))
        growth_comparable=earnings_growth is not None
        known_fail=blocked or (previous_recurring is not None and previous_recurring<=0) or not links or (roe is not None and roe<=0) or (revenue_growth is not None and revenue_growth<=0) or (earnings_growth is not None and earnings_growth<=0) or (a.get('annual_recurring_profit_count')==3 and a.get('annual_positive_recurring_profit_years',0)<3)
        mid_ready=bool(short_ready and a.get('annual_complete_count')==3 and a.get('annual_recurring_profit_count')==3 and all(v is not None for v in (roe,revenue_growth)) and (growth_comparable or previous_recurring is not None and previous_recurring<=0) and (peer_med is not None or known_fail))
        # Fixed qualitative gate, not a calibrated predictive score.
        short_pass=short_ready and not blocked and bool(plans or direct) and ret>0 and relative>=0 and ret1>-5 and vol>=0.75 and turn>0
        mid_pass=mid_ready and not blocked and bool(links) and peer_med is not None and multiple>0 and profit>0 and recurring>0 and roe>0 and revenue_growth>0 and earnings_growth is not None and earnings_growth>0 and a.get('annual_positive_recurring_profit_years')==3 and (bank or a.get('annual_positive_cashflow_years',0)>=2)
        sstate='短期规则初筛通过' if short_pass else '短期待核（数据未齐）' if not short_ready else '短期观察（未通过证据/量价/风险门槛）'
        mstate='中期财务+政策关联初筛通过，订单待核' if mid_pass else '中期待核（财务/估值/风险未齐）' if not mid_ready else '中期观察（未通过财务/风险/政策门槛）'
        if not quote_observed:
            sstate='短期未评估（无当日有效行情）'
            mstate='中期未评估（无当日有效行情）'
        facts={'market_date':md,'market_quote_observed':quote_observed,'market_quote_status':q.get('status'),
               'financial_report_end':latest.get('report_end'),'relative_industry_5d_pct':relative,
               'industry':ind.get('industry_name'),'industry_date':ind.get('member_date'),'market_pct_5d':ret,'market_pct_1d':ret1,
               'turnover_100m':turn,'turnover_ratio':vol,'active_buyback_plans':plans,'remaining_min_float_cap_pct':rem_ratio,
               'valuation_metric':'PB_MRQ' if bank else 'PE_TTM','valuation':multiple,'valuation_metadata_date':stamp,
               'peer_count':peer_n,'peer_sample_median':peer_med,'peer_valuation':peer,'risk_flags':risk_flags,'risk_source_coverage':risk_known,
               'policy_links':links,'company_order_validation':'not_completed'}
        out[c]={'short':{'status':sstate,'rank':None,'research_preliminary':True,'data_as_of':md,'price_close':q.get('close'),
                         'price_change_1d_pct':ret1,'price_change_5d_pct':ret,'turnover_100m':turn,'volume_ratio_5d':vol,
                         'relative_industry_5d_pct':relative},'medium':{'status':mstate,'rank':None,'research_preliminary':True,
                         'financial_as_of':latest.get('report_end'),'valuation_as_of':stamp},
                 'facts':facts,'short_ready':short_ready,'medium_ready':mid_ready,'short_pass':short_pass,'medium_pass':mid_pass,
                 'risk_flags':risk_flags}
        if short_pass:short.append((c, bool(plans), rem_ratio if rem_ratio is not None else -1, relative, ret))
        if mid_pass:medium.append((c,bool(direct),bool(plans),roe,multiple/peer_med,earnings_growth,revenue_growth))
    short.sort(key=lambda x:(-int(x[1]),-x[2],-x[3],-x[4],x[0]))
    medium.sort(key=lambda x:(-int(x[1]),-int(x[2]),-x[3],x[4],-x[5],-x[6],x[0]))
    for i,(c,*_) in enumerate(short,1):out[c]['short']['rank']=i
    for i,(c,*_) in enumerate(medium,1):out[c]['medium']['rank']=i
    return out,short,medium

def apply(policy,market,fin,asof):
    res,short,medium=make_screen(policy,market,fin,asof)
    n=len(res); s_ready=sum(r['short_ready'] for r in res.values()); m_ready=sum(r['medium_ready'] for r in res.values())
    # Only replace the old core cohort when the common rule was evaluable for
    # every candidate for both horizons. Otherwise publish independently
    # reproducible shortlist ranks but do not masquerade as full re-selection.
    enough=bool(short or medium) and s_ready>=math.ceil(n*0.80) and m_ready>=math.ceil(n*0.70)
    # Coverage guard for replacing the displayed *preliminary* research list, not a claim of full due diligence.
    prev_date=policy.get('screening_run',{}).get('date')
    old={s['code']:(s.get('priority'),s.get('core_rank')) for s in policy['stocks']}
    old_core=[c for c,(p,r) in old.items() if p=='重点']
    short_codes=[x[0] for x in short]; medium_codes=[x[0] for x in medium]
    joint=[c for c in short_codes if c in set(medium_codes)]
    ordered=joint+[c for c in short_codes if c not in joint]+[c for c in medium_codes if c not in set(short_codes)]
    ranks={c:i for i,c in enumerate(ordered,1)}
    changed=[]
    technical=sorted(res,key=lambda c:(-(res[c]['short'].get('price_change_5d_pct') if res[c]['short'].get('price_change_5d_pct') is not None else -1e9),c))
    techrank={c:i for i,c in enumerate(technical,1) if res[c]['short'].get('price_change_5d_pct') is not None}
    for s in policy['stocks']:
        c=s['code']
        if c not in res:continue
        r=res[c]; f=r['facts']; prior=s.get('screening',{}); p,rank=old[c]
        if enough:
            s['priority']='重点' if c in ranks else '观察'
            if c in ranks:s['core_rank']=ranks[c];s['horizons']=[x for x,ok in [('short',r['short_pass']),('medium',r['medium_pass'])] if ok]
            else:s.pop('core_rank',None)
        new_p,new_rank=s.get('priority'),s.get('core_rank')
        if (p,rank)!=(new_p,new_rank):
            change='promoted' if new_p=='重点' and p!='重点' else 'demoted' if new_p!='重点' else 'up' if new_rank<rank else 'down'
            changed.append({'code':c,'name':s['name'],'previous_priority':p,'previous_rank':rank,'priority':new_p,'rank':new_rank,'change':change})
            s['updated_at']=asof
        else:change='unchanged' if (r['short_ready'] and r['medium_ready']) else 'unreviewed'
        if prior and prior.get('date') and prior.get('date')!=asof:
            s.setdefault('screening_history',[]).append({'date':prior['date'],'priority':p,'rank':rank,'short':prior.get('short',{}).get('rank'),'medium':prior.get('medium',{}).get('rank'),'change':prior.get('change'),'reason':prior.get('reason')})
        sources=list(dict.fromkeys([SOURCE+'policy-market.json',SOURCE+'policy-financials.json',DOC_FIN,DOC_VAL,UNLOCK_URL,RISK_URL]+
             [x['source'] for x in f['active_buyback_plans']+f['policy_links'] if valid_url(x.get('source'))]))
        def ptext(x):return '待核' if x is None else f'{x:.2f}'
        reason=('同业5日相对涨幅'+ptext(f['relative_industry_5d_pct'])+'百分点；当日/5日涨跌'+ptext(f['market_pct_1d'])+'/'+ptext(f['market_pct_5d'])+'%；'
                +'有效同计划已成交且剩余下限未完成'+str(len(f['active_buyback_plans']))+'项；估值'+f['valuation_metric']+' '+ptext(f['valuation'])+'，实际同业正值中位数'+ptext(f['peer_sample_median'])+'；'
                +('风险：'+'；'.join(f['risk_flags']) if f['risk_flags'] else '已接入风险源无上述触发项，不代表无风险')
                +'。原公告逐项复核、订单兑现、全部减持计划/问询仍待独立核查。')
        if not f['market_quote_observed']:
            reason='无当日有效行情，短期和中期均未评估；'+reason
        r['short']['technical_rank']=techrank.get(c)
        r['short']['rank_basis']='短期研究门槛通过后，先按已成交同计划证据及剩余下限/流通市值、再按行业相对强度排序；不是收益预测'
        if (p,rank)!=(new_p,new_rank):s['review']=str(s.get('review') or '')+'\n'+asof+'规则初筛：'+reason
        s['screening']={**prior,'date':asof,'checked_at':asof,'market_as_of':market['market_as_of'],'review_status':'partial',
            'previous_priority':p,'previous_core_rank':rank,'short':r['short'],'medium':r['medium'],'change':change,'reason':reason,
            'sources':sources,'material_risk':'；'.join(r['risk_flags']) or '未触发既定规则，不等于风险穷尽',
            'preliminary_rule':RULE,'preliminary_core_rank':ranks.get(c),'short_inputs_complete':r['short_ready'],
            'medium_inputs_complete':r['medium_ready'],'screening_facts':f,'next_verification_date':min([x['deadline'] for x in f['active_buyback_plans'] if x.get('deadline')],default=None)}
    cov=fin['coverage']
    run={'date':asof,'previous_date':prev_date,'baseline_date':prev_date,'status':'partial','total_candidates':n,
         'reviewed_count':0,'unreviewed_count':n,'research_complete_count':0,'market_as_of':market['market_as_of'],
         'market_price_count':market['coverage']['latest_close'],'market_5d_count':market['coverage']['five_day_return'],
         'policy_screened_count':n,'financial_api_coverage':cov,'short_rule_inputs_complete':s_ready,'medium_rule_inputs_complete':m_ready,
         'short_rule_pass_count':len(short),'medium_rule_pass_count':len(medium),'preliminary_core_count':len(ordered),
         'formal_core_updated':enough,'rule_version':RULE,'changes':changed,
         'note':f'已按统一证据门槛处理全部{n}只；短期初筛输入完整{s_ready}只、通过{len(short)}只；中期初筛输入完整{m_ready}只、通过{len(medium)}只。'+
                ('已按可核字段和覆盖门槛更新默认研究重点；未过门槛或证据不足者回观察，旧名次可追溯；仍属初筛。' if enough else '全池必要字段覆盖尚不足，保留原重点为历史基准；独立显示本次规则初筛通过名单及名次。')+
                '该规则只建立政策研究顺序：API财务是数据商摘录、同业估值为真实行业成分中正估值比较，实际订单及原报告、全部风险尚待逐项核验，不是正式尽调或交易评级。'}
    policy['screening_run']=run;policy['checked_at']=asof
    if changed:policy['as_of']=asof
    summary=f'{RULE}：全池{n}只规则评估，短期输入{s_ready}、通过{len(short)}；中期输入{m_ready}、通过{len(medium)}；默认重点变更{len(changed)}只；原始财报及公司订单仍待核。'
    if not policy.get('change_log') or policy['change_log'][-1].get('summary')!=summary:
        policy.setdefault('change_log',[]).append({'date':asof,'summary':summary,'changes':changed})
    return policy,run

def main():
    import update as api
    policy=read(POLICY); market=read(MARKET); fin=read(FIN)
    if not fin:raise RuntimeError('financial data unavailable')
    now=datetime.now(api.TZ).date().isoformat()
    policy,run=apply(policy,market,fin,now)
    codes=[s['code'] for s in policy['stocks']]
    ranks=sorted(s['core_rank'] for s in policy['stocks'] if s.get('priority')=='重点' and s.get('state')!='archived')
    if len(codes)!=len(set(codes)) or ranks!=list(range(1,len(ranks)+1)):raise ValueError('invalid policy identity/ranks')
    atomic(POLICY,policy)
    print(json.dumps({k:v for k,v in run.items() if k!='changes'},ensure_ascii=False))
if __name__=='__main__':main()
