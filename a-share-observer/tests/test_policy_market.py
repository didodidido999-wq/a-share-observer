"""Daily policy market quotes: complete universe, strict data provenance and date checks."""
import pandas as pd
import pytest
from policy_market import build

def sample(dates,missing=False):
    rows=[]
    for k in range(3500):
        sym=f'{600000+k:06d}.SH'
        for i,d in enumerate(dates):
            rows.append({'thscode':sym,'date':d,'open_price':10+i,'high_price':11+i,'low_price':9+i,
                 'close_price':None if missing and k==0 and i==len(dates)-1 else 10+i,
                 'volume':1000,'turnover':100000000*(i+1)})
    return pd.DataFrame(rows)

DATES=['2026-11-27','2026-11-30','2026-12-01','2026-12-02','2026-12-03','2026-12-04']

def test_all_candidates_not_fixed_300_reference():
    result=build({'stocks':[{'code':'600000','name':'A'},{'code':'600001','name':'B'}]},sample(DATES),'2026-12-04','2026-12-06T10:00:00+08:00')
    assert result['coverage']['latest_close']==2
    row=result['stocks'][0]
    assert row['close']==15 and row['pct_5d']==50.0
    assert round(row['pct_1d'],2)==7.14 and row['volume_ratio_5d']==2.0

def test_missing_quotes_are_not_zero_or_suspension():
    with pytest.raises(ValueError,match='insufficient'):
        build({'stocks':[{'code':'600000','name':'A'},{'code':'600001','name':'B'}]},sample(DATES,missing=True),'2026-12-04','t')

def test_stale_api_date_rejected():
    with pytest.raises(ValueError,match='Market date mismatch'):
        build({'stocks':[{'code':'600000','name':'A'}]},sample(['2026-12-03','2026-12-04']),'2026-12-03','t')

def test_duplicate_stock_code_rejected():
    with pytest.raises(ValueError,match='unique'):
        build({'stocks':[{'code':'600000','name':'A'},{'code':'600000','name':'A'}]},sample(DATES),'2026-12-04','t')
