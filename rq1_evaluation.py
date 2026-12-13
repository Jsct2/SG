"""Exploratory RQ1 benchmark: three classical text models, standard library only."""
import csv, json, math, random, re
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data" / "archive" / "IMDB_reviews.json"
SYNTHETIC = ROOT / "rq1_synthetic_test.csv"
REDDIT_TRAIN = ROOT / "rq1_reddit_training.csv"
SEED, PER_CLASS, HOLDOUT = 41, 2500, .20
TOKEN = re.compile(r"(?u)\b\w+\b|[^\w\s]")

def tokens(text):
    words = TOKEN.findall(str(text).lower())
    return words + [words[i] + "__" + words[i+1] for i in range(len(words)-1)]

def load_imdb():
    rng = random.Random(SEED)
    reservoirs = {0: [], 1: []}; seen = Counter()
    with DATA.open(encoding="utf-8") as f:
        for line in f:
            try: row = json.loads(line)
            except json.JSONDecodeError: continue
            label = row.get("is_spoiler")
            text = row.get("review_text")
            if not isinstance(label, bool) or not isinstance(text, str) or len(text) < 30: continue
            y = int(label); seen[y] += 1
            item = (text, y)
            bucket = reservoirs[y]
            if len(bucket) < PER_CLASS: bucket.append(item)
            else:
                j = rng.randrange(seen[y])
                if j < PER_CLASS: bucket[j] = item
    if min(map(len, reservoirs.values())) < PER_CLASS:
        raise RuntimeError(f"Insufficient IMDb samples: {list(map(len, reservoirs.values()))}")
    rows = reservoirs[0] + reservoirs[1]; rng.shuffle(rows)
    return rows, seen

def split(rows):
    rng = random.Random(SEED); by = {0: [], 1: []}
    for x in rows: by[x[1]].append(x)
    train, test = [], []
    for y in (0, 1):
        rng.shuffle(by[y]); n = int(len(by[y]) * HOLDOUT)
        test += by[y][:n]; train += by[y][n:]
    rng.shuffle(train); rng.shuffle(test)
    return train, test

def vectorize_fit(texts, max_features=25000):
    docs = [Counter(tokens(t)) for t in texts]
    df = Counter(k for d in docs for k in d)
    vocab = {w:i for i,(w,_) in enumerate(df.most_common(max_features))}
    idf = [math.log((1+len(docs))/(1+df[w]))+1 for w in vocab]
    return vocab, idf

def vectorize(texts, vocab, idf):
    out=[]
    for text in texts:
        counts=Counter(tokens(text)); row={}
        for w,c in counts.items():
            i=vocab.get(w)
            if i is not None: row[i]=(1+math.log(c))*idf[i]
        norm=math.sqrt(sum(v*v for v in row.values())) or 1
        out.append({i:v/norm for i,v in row.items()})
    return out

def dot(a,b): return sum(v*b.get(i,0) for i,v in a.items())

class NB:
    def fit(self, X, y):
        self.prior=[0,0]; self.count=[defaultdict(float),defaultdict(float)]; self.total=[0.,0.]
        for x,label in zip(X,y):
            self.prior[label]+=1
            for i,v in x.items(): self.count[label][i]+=v; self.total[label]+=v
        self.v=max((i for row in self.count for i in row),default=0)+1
        self.logprior=[math.log(n/len(y)) for n in self.prior]
        self.logprob=[]
        for c in (0,1): self.logprob.append({i:math.log((self.count[c].get(i,0)+1)/(self.total[c]+self.v)) for i in range(self.v)})
        return self
    def score(self,x): return [self.logprior[c]+sum(v*self.logprob[c].get(i, math.log(1/(self.total[c]+self.v))) for i,v in x.items()) for c in (0,1)]

class BernoulliNB:
    """Bernoulli Naive Bayes over binary unigram/bigram feature presence."""
    def fit(self,X,y):
        self.docs=[0,0]; self.present=[defaultdict(int),defaultdict(int)]
        for x,label in zip(X,y):
            self.docs[label]+=1
            for i in x: self.present[label][i]+=1
        self.v=max((i for row in self.present for i in row),default=0)+1
        self.logprior=[math.log(n/len(y)) for n in self.docs]
        self.log_absent=[]; self.log_present=[]
        for c in (0,1):
            lp=[]; la=[]
            for i in range(self.v):
                p=(self.present[c].get(i,0)+1)/(self.docs[c]+2)
                lp.append(math.log(p)); la.append(math.log1p(-p))
            self.log_present.append(lp); self.log_absent.append(la)
        self.base=[self.logprior[c]+sum(self.log_absent[c]) for c in (0,1)]
        return self
    def score(self,x):
        return [self.base[c]+sum(self.log_present[c][i]-self.log_absent[c][i] for i in x if i<self.v) for c in (0,1)]

class SGD:
    def __init__(self, loss, epochs=12, rate=.08, reg=1e-5): self.loss,self.epochs,self.rate,self.reg=loss,epochs,rate,reg
    def fit(self,X,y):
        self.w=defaultdict(float); self.b=0.; rng=random.Random(SEED)
        order=list(range(len(y))); step=0
        for _ in range(self.epochs):
            rng.shuffle(order)
            for ix in order:
                x=X[ix]; yy=1 if y[ix] else -1; margin=yy*(dot(x,self.w)+self.b)
                grad= (1/(1+math.exp(min(35,max(-35,margin))))) if self.loss=='log' else (1. if margin<1 else 0.)
                eta=self.rate/math.sqrt(1+step/5000); step+=1
                for i,v in x.items(): self.w[i]=(1-eta*self.reg)*self.w[i]+eta*grad*yy*v
                self.b+=eta*grad*yy
        return self
    def score(self,x):
        z=dot(x,self.w)+self.b
        return [-z,z]

def metrics(y, pred):
    tp=sum(a==1 and b==1 for a,b in zip(y,pred)); fp=sum(a==0 and b==1 for a,b in zip(y,pred)); fn=sum(a==1 and b==0 for a,b in zip(y,pred)); tn=len(y)-tp-fp-fn
    p=tp/(tp+fp) if tp+fp else 0; r=tp/(tp+fn) if tp+fn else 0
    return {'n':len(y),'accuracy':(tp+tn)/len(y),'precision':p,'recall':r,'f1':2*p*r/(p+r) if p+r else 0,'tn':tn,'fp':fp,'fn':fn,'tp':tp}

def evaluate(name, model, Xtr, ytr, X, y):
    model.fit(Xtr,ytr); pred=[1 if model.score(x)[1]>model.score(x)[0] else 0 for x in X]
    return metrics(y,pred),pred

def load_reddit_training():
    with REDDIT_TRAIN.open(encoding='utf-8-sig',newline='') as f:
        rows=list(csv.DictReader(f))
    if not rows or any(r.get('spoiler_label','') not in {'0','1'} for r in rows):
        raise RuntimeError('Reddit training file is missing spoiler annotations.')
    return [(r['text'],int(r['spoiler_label'])) for r in rows], rows

def main():
    reddit_rows, annotation_rows=load_reddit_training()
    imdb_rows, imdb_seen=load_imdb()
    with SYNTHETIC.open(encoding='utf-8-sig',newline='') as f: synth=list(csv.DictReader(f))
    ys=[int(r['label']) for r in synth]
    synth_counts=Counter(ys)
    specs=[('Multinomial Naive Bayes',NB),('Bernoulli Naive Bayes',BernoulliNB),('TF-IDF Logistic Regression (SGD)',lambda:SGD('log')),('TF-IDF Linear SVM (hinge SGD)',lambda:SGD('hinge'))]
    sources={'IMDb only':imdb_rows,'Reddit only':reddit_rows,'IMDb + Reddit':imdb_rows+reddit_rows}
    results={}; breakdown={}; predictions={}; vocab_coverage={}
    test_texts=[r['text'] for r in synth]
    for source,train in sources.items():
        vocab,idf=vectorize_fit([x[0] for x in train]); Xtr=vectorize([x[0] for x in train],vocab,idf)
        ytr=[x[1] for x in train]; Xs=vectorize(test_texts,vocab,idf)
        vocab_coverage[source]=sum(len(set(tokens(t)) & set(vocab))/max(1,len(set(tokens(t)))) for t in test_texts)/len(test_texts)
        results[source]={}; predictions[source]={}
        for name,make_model in specs:
            model=make_model(); ms,ps=evaluate(name,model,Xtr,ytr,Xs,ys)
            results[source][name]=ms; predictions[source][name]=ps
            for typ in sorted(set(r['challenge_type'] for r in synth)):
                ix=[i for i,r in enumerate(synth) if r['challenge_type']==typ]
                breakdown.setdefault(source,{}).setdefault(typ,{})[name]=metrics([ys[i] for i in ix],[ps[i] for i in ix])
    with (ROOT/'rq1_predictions.csv').open('w',encoding='utf-8-sig',newline='') as f:
        pred_cols=[f'{source} :: {name}' for source in sources for name,_ in specs]
        w=csv.DictWriter(f,fieldnames=['id','show','cutoff_episode','text','label','challenge_type']+pred_cols); w.writeheader()
        for i,r in enumerate(synth):
            pred={f'{source} :: {name}':predictions[source][name][i] for source in sources for name,_ in specs}
            w.writerow({**r,**pred})
    anno_counts=Counter(int(r['spoiler_label']) for r in annotation_rows)
    report=['# RQ1: conventional models on implicit-spoiler stress test','',
      f'Exploratory comparison of three training conditions on the same {len(synth)}-row simulated test set ({synth_counts[1]} spoiler, {synth_counts[0]} non-spoiler examples).', '',
      f'IMDb source: `{DATA.relative_to(ROOT)}`; labels from `is_spoiler`. A balanced reservoir sample of {PER_CLASS:,} per class was drawn (seed {SEED}), for {len(imdb_rows):,} IMDb rows. Reddit source: `data/archive (1)/filtering/handlabeled/train.csv`; 160 comments were sampled across 8 shows and re-annotated for spoilers ({anno_counts[1]} spoiler, {anno_counts[0]} non-spoiler). The original Reddit relevant/irrelevant labels were not used as targets. Combined set: {len(imdb_rows)+len(reddit_rows):,} rows ({sum(y for _,y in imdb_rows+reddit_rows):,} spoiler, {len(imdb_rows)+len(reddit_rows)-sum(y for _,y in imdb_rows+reddit_rows):,} non-spoiler). For Reddit comments from episode E, assumed viewer cutoff is E-1; factual or indirect reveals from E or later are positive. Speculation, questions without factual disclosure, general reactions, and already-known recap are negative.', '',
      'Annotation caveat: this first pass was labeled by one AI annotator and has not been independently checked by a second annotator. It should be reviewed before treating metrics as research findings.', '',
      'Models: Multinomial Naive Bayes, Bernoulli Naive Bayes, TF-IDF Logistic Regression, and TF-IDF Linear SVM. Each is trained separately under each source condition, using unigram/bigram features and the same decision rule.', '',
      '## Results on the same simulated test set','', '| Training data | Model | Train N | Accuracy | Precision | Recall | F1 | TN | FP | FN | TP |','|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|']
    for source,train in sources.items():
      for name,_ in specs:
        m=results[source][name]
        report.append(f"| {source} | {name} | {len(train)} | {m['accuracy']:.3f} | {m['precision']:.3f} | {m['recall']:.3f} | {m['f1']:.3f} | {m['tn']} | {m['fp']} | {m['fn']} | {m['tp']} |")
    report += ['', 'Mean unique-token vocabulary coverage on the simulated test: ' + '; '.join(f'{k} {v:.1%}' for k,v in vocab_coverage.items()) + '.',
      '', '## Challenge-type breakdown for the combined model','', '| Type | N | Labels (0/1) | '+ ' | '.join(n for n,_ in specs)+' |', '|---|---:|---:|' + ' | '.join(['---:']*len(specs)) + '|']
    for typ,models in breakdown['IMDb + Reddit'].items():
      ix=[i for i,r in enumerate(synth) if r['challenge_type']==typ]; labels=Counter(ys[i] for i in ix)
      vals=' | '.join(f"{models[n]['recall']:.3f} / {models[n]['f1']:.3f}" for n,_ in specs)
      report.append(f"| {typ} | {len(ix)} | {labels[0]}/{labels[1]} | {vals} |")
    report += ['', 'Combined-model breakdown cells show Recall / F1.','',
      '## Interpretation and limits','',
      '- The test set remains assistant-authored simulation, so the evaluation does not estimate performance on naturally occurring Reddit comments.',
      '- Reddit-only training has 160 examples; the combined condition has 5,160 rows, of which Reddit is 3.1%. IMDb may dominate the combined model. The Reddit portion spans 8 shows, while the simulated test includes short, indirect wording, aliases, emojis, and decoys.',
      '- RQ1 can only be answered provisionally; a defensible conclusion needs a held-out real Reddit test set with spoiler labels independently checked by multiple annotators.',
      '- This experiment does not test alias dictionaries, external plot retrieval, or feature integration; those belong to RQ2/RQ3.']
    (ROOT/'rq1_results.md').write_text('\n'.join(report)+'\n',encoding='utf-8')
    print('\n'.join(report[:22]))
    print(f'\nWrote rq1_results.md and rq1_predictions.csv; synthetic examples: {len(synth)}')

if __name__=='__main__': main()
