"""No fabricated financial data or future buyback demand in policy prescreen."""
import pytest
from policy_rescreen import recent_plans, policy_links, make_screen
from policy_financials import financial_facts, yoy

def test_buyback_remnant_same_plan_only():
    rec={'id':'p','status':'executed','source':'https://example.org','date':'2026-12-03','deadline':'2027-01-03','actual_100m':1,'plan_min_100m':2,'plan_max_100m':3}
    s={'buyback_records':[rec,dict(rec,id='c',status='complete'),dict(rec,id='x',status='loan'),dict(rec,id='old',deadline='2026-12-01')]}
    p=recent_plans(s,'2026-12-06')
    assert len(p)==1 and p[0]['remaining_min_100m']==1
    assert recent_plans({'buyback_records':[dict(rec,actual_100m=None)]},'2026-12-06')==[]

def test_direct_event_not_leaked_to_other_stock():
    themes={'grid':{'policies':['a']}}
    events={'a':{'id':'a','status':'implemented','date':'2026-11-24','source':'https://example.org','stock_codes':['600001']}}
    assert not policy_links({'code':'600002','themes':['grid']},themes,events,'2026-12-06')
    assert policy_links({'code':'600001','themes':['grid']},themes,events,'2026-12-06')[0]['direct_company_scope']

def test_unknown_financial_values_not_zero_or_fake_growth():
    r=financial_facts({}, {}, {}, None)
    assert r['revenue'] is None and r['operating_cashflow'] is None and r['free_cashflow_proxy'] is None
    assert r['recurring_profit'] is None
    assert yoy(1,-1) is None and yoy(1,None) is None

def test_unmatched_pool_not_screened():
    with pytest.raises(ValueError,match='coverage mismatch'):
        make_screen({'stocks':[{'code':'600001'}]}, {'market_as_of':'2026-12-04','stocks':[]},
                    {'market_as_of':'2026-12-04','stocks':[]}, '2026-12-06')


def test_aggregate_etf_holdings_not_company_policy():
    from policy_rescreen import policy_links
    themes={'consumer':{'policies':['etf']}}
    events={'etf':{'id':'etf','status':'implemented','date':'2026-11-23','source':'https://example.org','stock_codes':['600001']}}
    assert not policy_links({'code':'600001','themes':['consumer']},themes,events,'2026-12-06')

def test_peer_benchmark_keeps_negative_as_observed_and_checks_coverage():
    from policy_peer_valuation import peer_record,financial
    members=['600001.SH','600002.SH','600003.SH','600004.SH']
    vals={c:{'pe_ttm':v,'batch_latest_metadata_date':'2026-12-06'} for c,v in zip(members,[10,20,30,-5])}
    p=peer_record('a','制造业',members,vals,'pe_ttm','2026-11-30','2026-12-06')
    assert p['returned_metric_count']==4 and p['negative_or_zero_count']==1 and p['median']==20
    assert financial('城商行')
    vals.pop(members[0])
    assert peer_record('a','制造业',members,vals,'pe_ttm','2026-11-30','2026-12-06')['median'] is None


def test_financial_collection_uses_unambiguous_identity_with_no_current_bar():
    from policy_financials import financial_candidate_symbols
    d='2026-12-11'
    codes=['60000'+str(i) for i in range(7)]
    rows=[{'code':c,'symbol':c+'.SH','date':d,'close':10,'status':'observed'} for c in codes]
    rows[-1].update(date=None,close=None,status='no_target_bar_not_equal_to_suspension')
    market={'market_as_of':d,'stocks':rows}
    assert financial_candidate_symbols(codes,market,d)==[c+'.SH' for c in codes]
    with pytest.raises(ValueError,match='stale'):
        financial_candidate_symbols(codes,market,'2026-12-14')
    with pytest.raises(ValueError,match='rows mismatch'):
        financial_candidate_symbols(codes,{**market,'stocks':rows[:-1]},d)
    with pytest.raises(ValueError,match='invalid or ambiguous'):
        financial_candidate_symbols(codes,{**market,'stocks':rows[:-1]+[dict(rows[-1],symbol='600004.SH')]},d)
    with pytest.raises(ValueError,match='invalid policy quote'):
        financial_candidate_symbols(codes,{**market,'stocks':rows[:-1]+[dict(rows[-1],close=10)]},d)
    twice=rows[:-2]+[dict(rows[-2],date=None,close=None,status=rows[-1]['status']),rows[-1]]
    with pytest.raises(ValueError,match='below 85%'):
        financial_candidate_symbols(codes,{**market,'stocks':twice},d)


def test_no_valid_same_session_quote_stays_unranked_in_both_horizons():
    d='2026-12-11'; c='600001'
    policy={'stocks':[{'code':c,'name':'样本','themes':[]}],'themes':[],'events':[]}
    fin={'market_as_of':d,'stocks':[{'code':c,'financial_facts':{'parent_net_profit':3,'recurring_profit':2}}]}
    for lacks in [{'date':None,'status':'no_target_bar_not_equal_to_suspension'},
                  {'date':'2026-12-10','status':'observed','close':10,'pct_5d':9}]:
        out,short,medium=make_screen(policy,{'market_as_of':d,'stocks':[{'code':c,**lacks}]},fin,d)
        r=out[c]
        assert not short and not medium and not r['short_ready'] and not r['medium_ready']
        assert r['short']['price_close'] is None and r['short']['price_change_5d_pct'] is None
        assert '无当日有效行情' in r['short']['status'] and '无当日有效行情' in r['medium']['status']
