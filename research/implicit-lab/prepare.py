"""Build the tiny English intent model and per-episode fan term indexes, locally.
Only the four development shows supervise the model. No test text is shipped.
"""
import argparse, csv, hashlib, io, json, math, re, sys, unicodedata, urllib.request, zipfile
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / 'data' / 'implicit-lab'
BENCH = DATA
MATCH = DATA / 'matching' / 'filtering'
OUT = DATA
HELD = {'attack_on_titan', 'kaguya_sama_love_is_war', 'arcane', 'legend_of_korra'}
SOURCES = {
    'match.zip': ('https://www.kaggle.com/api/v1/datasets/download/bobotran/spoiler-matching',
                  '81c55fd56f0979947588121f86f40a2447e3b48b9b78e6d6b3661f99aa7babaf'),
    'potion.model.safetensors': ('https://huggingface.co/minishlab/potion-base-8M/resolve/main/model.safetensors',
                                 'f65d0f325faadc1e121c319e2faa41170d3fa07d8c89abd48ca5358d9a223de2'),
    'potion.tokenizer.json': ('https://huggingface.co/minishlab/potion-base-8M/resolve/main/tokenizer.json',
                              'e67e803f624fb4d67dea1c730d06e1067e1b14d830e2c2202569e3ef0f70bb50'),
}


def fetch(data_only):
    for name, (url, expected) in SOURCES.items():
        if data_only and name != "match.zip": continue
        path = DATA / name
        if not path.exists():
            with urllib.request.urlopen(url, timeout=150) as resp:
                data = resp.read()
            if hashlib.sha256(data).hexdigest() != expected:
                raise ValueError(f'Unrecognized download for {name}. Review the upstream version.')
            path.write_bytes(data)
        if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
            raise ValueError(f'File differs from pinned version: {path}')
    with zipfile.ZipFile(DATA / 'match.zip') as z:
        for sub in ('handlabeled/train', 'handlabeled/dev', 'handlabeled/test',
                    'unlabeled/chunk_00', 'unlabeled/chunk_01'):
            name = sub + '.csv'
            (MATCH / name).parent.mkdir(exist_ok=True, parents=True)
            (MATCH / name).write_bytes(z.read('filtering/' + name))


def readcsv(path, header=False):
    with path.open(encoding='utf-8-sig', newline='') as f:
        yield from (csv.DictReader(f) if header else csv.reader(f))


def save(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')


def normal(t):
    return unicodedata.normalize('NFKC', t).lower().replace('’', "'")


def key(t):
    return re.sub('[^a-z0-9]', '', normal(t))


def split_data():
    shows = json.loads((ROOT / 'extension' / 'episode_catalog.json').read_text(encoding='utf-8'))['shows']
    ids = {s['title']: k for k, s in shows.items()}
    ids['Demon Slayer'] = 'demon_slayer_kimetsu_no_yaiba'
    files = ROOT / 'research' / 'rq1'
    by_split = defaultdict(list)
    excluded = set()
    for tag, name in [('synthetic', 'rq1_synthetic_test.csv'), ('rq160', 'rq1_reddit_training.csv')]:
        for r in readcsv(files / name, True):
            excluded.add(key(r['text']))
            by_split[tag].append(dict(id=r['id'], show=ids.get(r['show'], r['show']),
                tau=int(r['cutoff_episode']), text=r['text'], y=int(r.get('label',r.get('spoiler_label'))),
                kind=r.get('challenge_type', r.get('spoiler_type'))))
    # The filtering files split comments, not series. Regroup to enforce a series-level holdout.
    # The public dataset labels episode relevance, NOT spoiler status.
    examples = []
    for src in ['train', 'dev', 'test']:
        for i, (irrelevant, text, show, episode) in enumerate(readcsv(MATCH / 'handlabeled' / (src+'.csv'))):
            if len(key(text)) < 2 or show not in shows: continue
            split = 'held' if show in HELD else 'train' if src == 'train' else 'validation'
            examples.append((split, dict(id=f'{src}-{i}', text=text, show=show, tau=int(episode)-1, y=1-int(irrelevant))))
    for group in ['held', 'validation', 'train']:
        for split,r in examples:
            if split != group or key(r['text']) in excluded: continue
            excluded.add(key(r['text']))
            by_split[split].append(r)
    for split,rows in sorted(by_split.items()):
        save(BENCH / (split+'.json'), rows)
        print(split,len(rows),sum(x['y'] for x in rows),sorted(set(x['show'] for x in rows)))
    return by_split,excluded,shows


def style(t):
    return re.findall('[a-z]+', normal(t))


def learn_intent(rows):
    # Linear classifier on static word vectors + regularized word residuals.
    # Distributivity lets the extension use one scalar per token, not a neural runtime.
    import numpy as np
    from scipy.sparse import csr_matrix, hstack
    from sklearn.feature_extraction.text import CountVectorizer
    from sklearn.linear_model import LogisticRegression
    with (DATA/'potion.model.safetensors').open('rb') as f:
        meta=json.loads(f.read(int.from_bytes(f.read(8),'little')))['embeddings']
        assert meta['dtype']=='F32' and meta['shape']==[29528,256] and meta['data_offsets'][0]==0
        emb=np.frombuffer(f.read(),dtype='<f4').reshape(meta['shape']).astype(float)
    vocab=json.loads((DATA/'potion.tokenizer.json').read_text(encoding='utf-8'))['model']['vocab']
    cv=CountVectorizer(analyzer=style, min_df=1)
    counts=cv.fit_transform([r['text'] for r in rows])
    words=cv.get_feature_names_out()
    ve=np.array([emb[vocab[w]] if w in vocab else np.zeros(256) for w in words])
    # sum(v_i)/sqrt(length) for both feature sets, including the unknown words in length
    length=np.array([max(1,len(style(r['text'])))**-.5 for r in rows])
    counts=counts.multiply(length[:,None]).tocsr()
    scale=1.0/np.median(np.linalg.norm(emb,axis=1))
    X=hstack([csr_matrix((counts @ ve)*scale), counts*.55])
    y=[r['y'] for r in rows]
    model=LogisticRegression(C=1.5,max_iter=1000,class_weight='balanced',random_state=41).fit(X,y)
    w=model.coef_[0]
    projection=emb @ w[:256]*scale
    table={token:float(projection[i]) for token,i in vocab.items() if re.fullmatch('[a-z]+',token)}
    for token,val in zip(words,w[256:]):
        table[token]=table.get(token,0)+float(val)*.55
    # Use an array of entries so keys such as "constructor" are safe.
    payload={'bias':round(model.intercept_[0],6), 'weights':{k:round(v,4) for k,v in sorted(table.items())}}
    save(BENCH/'intent.json',payload)
    # The JS tokenizer consumes complete Latin words, no WordPiece continuation tokens.
    # Retain only high-cosine neighbors as optional, lower-weight search expansions.
    keys=[k for k in table if len(k)>3 and k in vocab]
    v=np.array([emb[vocab[k]] for k in keys], dtype=np.float32)
    v /= np.maximum(np.linalg.norm(v,axis=1, keepdims=True),1e-8)
    neighbors={}
    for j in range(0,len(v),256):
        sim=v[j:j+256] @ v.T
        for i,a in enumerate(sim):
            pool=np.flatnonzero(a>.69)
            names=[keys[k] for k in sorted(pool,key=lambda k:-a[k]) if k!=i+j][:3]
            if names: neighbors[keys[i+j]]=names
    print('semantic neighbors',len(neighbors))
    save(BENCH/'neighbors.json',neighbors)


def fan_index(excluded,shows):
    # Bayesian shrinkage of document frequency per discussion against the whole-show mean.
    # Only aggregate episode spikes survive. Never store a comment, username or post identifier.
    topics=json.loads(Path(__file__).with_name('events.json').read_text())
    lookup={w:topic for topic,ws in topics.items() for w in ws}
    joint=defaultdict(Counter)
    stats=defaultdict(Counter)
    freq=defaultdict(Counter)
    counts=Counter()
    skipped=0
    invalid=0
    eligible={(s,e['number']) for s,item in shows.items() for e in item['episodes']}
    for part in ('chunk_00','chunk_01'):
        for _,text,s,ep in readcsv(MATCH / 'unlabeled' / (part+'.csv')):
            t=normal(text)
            e=int(ep)
            if (s,e) not in eligible:
                invalid+=1
                continue
            if key(t) in excluded or '>!' in t or '](/s' in t or 'http' in t:
                skipped+=1
                continue
            terms=set(w for w in re.findall(r"[a-z]+",t) if 3<=len(w)<=20)
            for topic in {lookup[w] for w in terms if w in lookup}:
                joint[s,topic,e].update(terms)
            stats[s,e].update(terms)
            freq[s].update(terms)
            counts[s,e]+=1
    out={}
    totals={s:sum(n for (k,_),n in counts.items() if k==s) for s in shows}
    for (s,e),ds in sorted(stats.items()):
        score={}
        for word,n in ds.items():
            if n<3: continue
            expected=counts[s,e]*(freq[s][word]+1)/(totals[s]+2)
            # Cap at 1; reduce confidence for low support and noisy episode titles.
            strength=math.log((n+1)/(expected+1))*n/(n+4)
            if strength>.28: score[word]=round(min(1,strength/1.9),3)
        out.setdefault(s,{})[e]=dict(sorted(score.items(),key=lambda r:(-r[1],r[0]))[:160])
    print('fan documents',sum(counts.values()),'episodes',len(stats),'excluded',skipped,'uncovered',invalid)
    save(BENCH/'fans.json',out)
    # Within the same episode, does a term occur in unusually many mentions of a given event?
    # For a character mentioned in nearly every episode, raw co-mentions would reward large threads.
    event_index={}
    for (s,topic,e), hits in sorted(joint.items()):
        scores={}
        N=counts[s,e]
        for word,n in hits.items():
            if n<3 or len(word)<3 or word in lookup: continue
            total=sum(joint[s,topic,j].get(word,0) for j in out[s])
            doc=stats[s,e][word]
            burst=math.log1p(n)*math.sqrt((n+1)/(doc+10))*(n/total)**.35
            scores[word]=round(burst,3)
        if scores:
            event_index.setdefault(s,{}).setdefault(topic,{})[e]=dict(sorted(scores.items(),key=lambda r:(-r[1],r[0]))[:90])
    save(BENCH/'events.json',{'terms':topics,'spikes':event_index})


def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('--download',action='store_true')
    ap.add_argument('--data-only',action='store_true')
    args=ap.parse_args()
    BENCH.mkdir(parents=True,exist_ok=True)
    if args.download: fetch(args.data_only)
    split,excluded,shows=split_data()
    import subprocess
    for option in ([],['--second'],['--third']):
        subprocess.run([sys.executable,str(Path(__file__).with_name('sample.py')),*option],check=True)
    if args.data_only: return
    learn_intent(split['train'])
    fan_index(excluded,shows)
    model={k:json.loads((BENCH/(k+'.json')).read_text(encoding='utf-8')) for k in ['intent','neighbors','fans','events']}
    for k in model:
        print(k,len(json.dumps(model[k])))
    (OUT/'implicit_model.js').write_text('// Generated by research/implicit-lab/prepare.py. See NOTICE.md for credits.\n'
        + 'globalThis.SG_IMPLICIT_MODEL ??= ' +json.dumps(model,sort_keys=True,separators=(',',':'))+';\n',encoding='utf-8')


if __name__=='__main__': main()
