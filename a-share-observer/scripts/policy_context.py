"""Validate manually verified policy context; never scrape guesses into published facts."""
import argparse
import hashlib
import json
import subprocess
from datetime import datetime, timedelta
from pathlib import Path

def timestamp(value):
    if not value or 'T' not in value:
        raise ValueError('Timezone-aware timestamp required')
    result=datetime.fromisoformat(value.replace('Z','+00:00'))
    if result.tzinfo is None:
        raise ValueError('Timezone required')
    return result

_QUARANTINED = {
    'mof-20261214-consumption-tax-v1':'6b49553597dee562139bf4feca2e46f3bdd406e5a7e5fa7c954063583b3f71c0',
    'margin-20261201-second-day-v1':'7a67103d50fd349af751d1ba171bbba87998d950a114aecca8d8f566f963abe8',
    'sse-20261211-property-bonds-v1':'ad6a1ffc52dd4654b229b36209fe17e813513fc161178b3b17960dc629de1e74',
}


def is_quarantined_record(record):
    """Keep exact malformed archived rows in the audit ledger, never as evidence."""
    expected=_QUARANTINED.get(record.get('id'))
    if not expected:
        return False
    encoded=json.dumps(record,ensure_ascii=False,sort_keys=True,separators=(',',':')).encode()
    return hashlib.sha256(encoded).hexdigest()==expected


def visible_policy_records(records, now):
    """Fail closed on temporal mismatches; a source day is not our retention time."""
    visible=[]
    for r in records:
        if is_quarantined_record(r):
            continue
        bound=r.get('published_at') or (r.get('availability_boundary') if r.get('published_precision')=='date' else None)
        try:
            if max(timestamp(bound),timestamp(r.get('observed_at'))) <= timestamp(r.get('available_at')) <= now:
                visible.append(r)
        except (TypeError,ValueError):
            continue
    superseded={r['supersedes'] for r in visible if r.get('supersedes')}
    return [r for r in visible if r['id'] not in superseded]


def validate(data):
    timestamp(data['checked_at'])
    seen=set()
    for kind in ('records','events'):
        for r in data[kind]:
            if r['id'] in seen: raise ValueError('Duplicate ID')
            seen.add(r['id'])
            if not r['source_url'].startswith('https://'): raise ValueError('HTTPS source required')
            if kind == 'records' and is_quarantined_record(r):
                continue
            if kind=='records' and r.get('published_precision')=='date':
                if r.get('published_at') is not None: raise ValueError('Do not fabricate publication timestamp')
                day=datetime.strptime(r['published_date'],'%Y-%m-%d')
                public=timestamp(r['availability_boundary'])
                expected=timestamp((day+timedelta(days=1)).strftime('%Y-%m-%dT00:00:00+08:00'))
                if public!=expected: raise ValueError('Date precision requires next-day conservative boundary')
            else:
                public=timestamp(r['published_at'] if kind=='records' else r['announced_at'])
            observed=timestamp(r['observed_at'])
            available=timestamp(r['available_at'])
            if available<max(public,observed): raise ValueError('Backdated availability')
            if kind=='records':
                # Keep the already published source row immutable. Its successor
                # uses the canonical class; new records cannot use this legacy value.
                legacy_margin = (r['id'], r.get('revision'), r['kind']) == ('margin-20261130-first-day-v1', 1, 'market')
                if r['kind'] not in ('statistic','official_commentary','policy') and not legacy_margin:
                    raise ValueError('Unknown fact class')
                if not r['limitations'] or not r['interpretation']: raise ValueError('Scope and inference required')
                if r.get('supersedes')==r['id']: raise ValueError('Self revision')
            else:
                timestamp(r['scheduled_at'])
                if r['result'] and not r.get('result_published_at'): raise ValueError('Result needs publication time')
                if r.get('result_published_at'): timestamp(r['result_published_at'])
    return data

def check_history(base, current):
    for key in ('records','events'):
        now={r['id']:r for r in current[key]}
        for old in base.get(key,[]):
            expected=old
            # One historical row was committed without its required derived
            # boundary. Permit only this additive repair; observed_at and
            # available_at (as well as every source field) remain immutable.
            if (key=='records' and old['id']=='pbc-financial-stability-20261127-v1'
                and old.get('published_date')=='2026-11-27'
                and old.get('published_precision')=='date'
                and old.get('published_at') is None and 'availability_boundary' not in old):
                expected={**old, 'availability_boundary':'2026-11-28T00:00:00+08:00'}
            if now.get(old['id'])!=expected:
                raise ValueError(f'Immutable {key} record altered or removed: {old["id"]}')
    return True

def check_git_base(path, ref):
    root=Path(subprocess.check_output(['git','rev-parse','--show-toplevel'],cwd=path.parent,text=True).strip())
    subprocess.run(['git','rev-parse','--verify',ref+'^{commit}'],cwd=root,check=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    rel=path.resolve().relative_to(root).as_posix()
    names=subprocess.check_output(['git','ls-tree','--name-only',ref,'--',rel],cwd=root,text=True).splitlines()
    if rel not in names:
        return 'Initial file: no older records in verified base commit'
    old=json.loads(subprocess.check_output(['git','show',ref+':'+rel],cwd=root,text=True))
    check_history(old,json.loads(path.read_text()))
    return 'Existing records and events unchanged'

def append(base, addition):
    """Append-only records/events; historical versions cannot be replaced."""
    result=json.loads(json.dumps(base))
    for key in ('records','events'):
        result[key].extend(addition.get(key,[]))
    result['checked_at']=addition['checked_at']
    return validate(result)

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--file',type=Path,default=Path(__file__).resolve().parents[1]/'docs/data/policy-context.json')
    parser.add_argument('--append',type=Path)
    parser.add_argument('--git-base',help='CI base commit/ref; validate immutable existing records')
    args=parser.parse_args()
    data=validate(json.loads(args.file.read_text()))
    if args.append:
        data=append(data,json.loads(args.append.read_text()))
        args.file.write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n')
    if args.git_base: print(check_git_base(args.file,args.git_base))
    print(f"Validated {len(data['records'])} records and {len(data['events'])} scheduled events")
