"""Select an audit sample *without* using the detector's predictions or labels."""
import json, hashlib, sys
from pathlib import Path
base=Path(__file__).resolve().parents[2]/'data/implicit-lab'
rows=json.loads((base/'held.json').read_text(encoding='utf-8'))
def order(r):
    return hashlib.sha256(('sg-v6-audit-'+r['id']).encode()).hexdigest()
batch=3 if '--third' in sys.argv else 2 if '--second' in sys.argv else 1
selected=[]
for show in sorted(set(r['show'] for r in rows)):
    pool=sorted((r for r in rows if r['show']==show and 6<=len(r['text'].split())<=40),key=order)
    group=pool[(batch-1)*50:batch*50]
    assert len(group)==50
    for r in group:
        selected.append(r)
        if '--print' in sys.argv: print(len(selected),r['id'],show,r['tau']+1,r['text'])
target='review'+(str(batch) if batch>1 else '')+'.json'
labels=Path(__file__).with_name(target)
if labels.exists():
    data=json.loads(labels.read_text())
    assert [r['id'] for r in selected] == list(data)
    for r in selected:
        r['kind']=data[r['id']]
        r['y']=int(r['kind'] in ['implicit','explicit'])
    (base/target).write_text(json.dumps(selected),encoding='utf-8')
