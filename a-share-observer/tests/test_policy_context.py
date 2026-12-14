import importlib.util
import json
from pathlib import Path
import unittest
P=Path(__file__).resolve().parents[1]
s=importlib.util.spec_from_file_location('policy_context',P/'scripts/policy_context.py')
m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
class PolicyTests(unittest.TestCase):
 def setUp(self): self.d=json.loads((P/'docs/data/policy-context.json').read_text())
 def test_valid(self): m.validate(self.d)
 def test_legacy_margin_class_is_not_allowed_for_new_records(self):
  legacy=next(r for r in self.d['records'] if r['id']=='margin-20261130-first-day-v1')
  self.assertEqual(legacy['kind'],'market')
  with self.assertRaisesRegex(ValueError,'Unknown fact class'):
   m.append(self.d,{'checked_at':self.d['checked_at'],'records':[{**legacy,'id':'another-market-v1'}]})
 def test_backdate(self):
  self.d['records'][0]['available_at']='2026-01-01T00:00:00Z'
  with self.assertRaises(ValueError): m.validate(self.d)
 def test_no_duplicate_append(self):
  with self.assertRaises(ValueError): m.append(self.d,{'checked_at':self.d['checked_at'],'records':[self.d['records'][0]]})
 def test_result_timestamp(self):
  self.d['events'][0]['result']='actual'
  with self.assertRaises(ValueError):m.validate(self.d)
if __name__=='__main__':unittest.main()

class HistoryTests(unittest.TestCase):
 def test_one_time_stability_record_boundary_repair(self):
  fixed=next(r for r in json.loads((P/'docs/data/policy-context.json').read_text())['records']
             if r['id']=='pbc-financial-stability-20261127-v1')
  broken={k:v for k,v in fixed.items() if k!='availability_boundary'}
  base={'records':[broken],'events':[]}
  self.assertTrue(m.check_history(base,{'records':[fixed],'events':[]}))
  for changed in [
      {**fixed, 'available_at':'2026-11-28T00:00:00+08:00'},
      {**fixed, 'availability_boundary':'2026-11-27T00:00:00+08:00'},
      {**fixed, 'summary':'Changed'}]:
   with self.subTest(changed=changed):
    with self.assertRaises(ValueError): m.check_history(base,{'records':[changed],'events':[]})
  with self.assertRaises(ValueError):
   m.check_history({'records':[fixed],'events':[]},{'records':[broken],'events':[]})
 def test_immutable_record(self):
  old={'records':[{'id':'a','value':1}],'events':[]}
  with self.assertRaises(ValueError):m.check_history(old,{'records':[{'id':'a','value':2}],'events':[]})
 def test_append_preserved(self):
  self.assertTrue(m.check_history({'records':[{'id':'a'}],'events':[]},{'records':[{'id':'a'},{'id':'b'}],'events':[]}))
 def test_deleted_event(self):
  with self.assertRaises(ValueError):m.check_history({'records':[],'events':[{'id':'a'}]},{'records':[],'events':[]})


class QuarantineTests(unittest.TestCase):
 def test_only_the_unchanged_archived_row_is_quarantined(self):
  data=json.loads((P/'docs/data/policy-context.json').read_text())
  bad=next(r for r in data['records'] if r['id']=='margin-20261201-second-day-v1')
  good=next(r for r in data['records'] if r.get('supersedes')==bad['id'])
  self.assertTrue(m.is_quarantined_record(bad))
  self.assertFalse(m.is_quarantined_record(good))
  self.assertFalse(m.is_quarantined_record({**bad,'summary':'changed'}))
  self.assertIsNone(good['published_at'])
  self.assertEqual(good['availability_boundary'],'2026-12-03T00:00:00+08:00')
  self.assertGreaterEqual(m.timestamp(good['available_at']),m.timestamp(good['observed_at']))
  with self.assertRaisesRegex(ValueError,'Do not fabricate publication timestamp'):
   m.append(data,{'checked_at':data['checked_at'],'records':[{**bad,'id':'new-invalid-record'}]})

 def test_backdated_archive_cannot_be_used_as_evidence(self):
  data=json.loads((P/'docs/data/policy-context.json').read_text())
  bad=next(r for r in data['records'] if r['id']=='sse-20261211-property-bonds-v1')
  good=next(r for r in data['records'] if r.get('supersedes')==bad['id'])
  self.assertTrue(m.is_quarantined_record(bad))
  self.assertFalse(m.is_quarantined_record({**bad,'summary':'edited'}))
  m.validate(data)
  self.assertEqual(m.visible_policy_records([bad,good],m.timestamp('2026-12-12T12:00:00+08:00')),[])
  self.assertEqual(m.visible_policy_records([bad,good],m.timestamp(good['observed_at'])),[good])
  malformed={**bad,'id':'another-bad-record'}
  with self.assertRaisesRegex(ValueError,'Backdated availability'):
   m.append(data,{'checked_at':data['checked_at'],'records':[malformed]})
  self.assertEqual(m.visible_policy_records([malformed],m.timestamp(good['observed_at'])),[])

 def test_consumption_tax_date_only_error_is_immutable_and_superseded(self):
  data=json.loads((P/'docs/data/policy-context.json').read_text())
  bad=next(r for r in data['records'] if r['id']=='mof-20261214-consumption-tax-v1')
  good=next(r for r in data['records'] if r.get('supersedes')==bad['id'])
  self.assertTrue(m.is_quarantined_record(bad))
  self.assertFalse(m.is_quarantined_record({**bad,'period':'modified'}))
  self.assertEqual(m.visible_policy_records([bad,good],m.timestamp('2026-12-14T15:00:00+08:00')),[])
  self.assertEqual(m.visible_policy_records([bad,good],m.timestamp(good['observed_at'])),[good])
  with self.assertRaisesRegex(ValueError,'Do not fabricate publication timestamp'):
   m.append(data,{'checked_at':data['checked_at'],'records':[{**bad,'id':'unrelated-malformed-date'}]})
