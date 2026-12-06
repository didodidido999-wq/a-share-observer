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
