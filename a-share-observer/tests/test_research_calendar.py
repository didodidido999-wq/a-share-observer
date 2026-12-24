"""Validate reviewed exchange calendars independently of price archives."""
import json
from datetime import date,timedelta,datetime
from pathlib import Path
import unittest

SSE_2026='https://www.sse.com.cn/disclosure/announcement/general/c/c_20251222_10802507.shtml'
SSE_2027='https://www.sse.com.cn/disclosure/announcement/general/c/c_20261223_10841920.shtml'
# Exact holiday ranges from the official 2027 announcement; weekends remain closed.
RANGES=[('2027-01-01','2027-01-03'),('2027-02-05','2027-02-13'),('2027-04-03','2027-04-05'),('2027-05-01','2027-05-05'),('2027-06-09','2027-06-09'),('2027-09-15','2027-09-15'),('2027-10-01','2027-10-07')]
class CalendarTests(unittest.TestCase):
 def test_verified_calendar(self):
  c=json.loads((Path(__file__).resolve().parents[1]/'docs/data/research-calendar.json').read_text())
  self.assertEqual(c['source_url'],SSE_2027)
  self.assertIn(SSE_2026,c['source_urls'])
  self.assertIsNotNone(datetime.fromisoformat(c['verified_at'].replace('Z','+00:00')).tzinfo)
  start=date.fromisoformat(c['coverage_start']);end=date.fromisoformat(c['coverage_end'])
  self.assertEqual(start,date(2026,11,13));self.assertEqual(end,date(2027,12,31))
  expected=[];d=start;excluded=set()
  for a,b in RANGES:
   h=date.fromisoformat(a)
   while h<=date.fromisoformat(b):
    excluded.add(h.isoformat());h+=timedelta(days=1)
  self.assertEqual(c['holiday_exclusions_in_coverage'],sorted(excluded))
  while d<=end:
   if d.weekday()<5 and d.isoformat() not in excluded:expected.append(d.isoformat())
   d+=timedelta(days=1)
  self.assertEqual(c['sessions'],expected)
  self.assertEqual(sum(x.startswith('2026') for x in expected),35)
  self.assertEqual(sum(x.startswith('2027') for x in expected),243)
  self.assertNotIn('2026-11-15',expected)
  self.assertIn('2026-12-31',expected)
  self.assertEqual([x for x in expected if x>'2026-12-25'][:5],['2026-12-28','2026-12-29','2026-12-30','2026-12-31','2027-01-04'])
  self.assertEqual(c['supersedes']['sha256'],'a0fbf232f060fb166eb0601fd2abdd13b96d3a801c3d081fedf0bb1926b21316')
if __name__=='__main__':unittest.main()
