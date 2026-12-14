"""RQ1 benchmark: four classical text classifiers on the implicit-spoiler test set (standard library only).

Usage:
    python research/rq1/rq1_evaluation.py [--imdb PATH] [--folds 5] [--boot 2000]

Conditions that need IMDb are skipped, with a note in the report, when the IMDb file is missing.

What is reported for every training condition x model:
  * ROC-AUC and PR-AUC on the test set with bootstrap 95% intervals (threshold-free).
  * Precision / Recall / F1 at the models' default decision rule (score > 0), as in the first report.
  * The same at a threshold tuned on out-of-fold training scores, never on the test set.
  * In-domain AUC from k-fold cross-validation on the training data, per source.
  * Trivial baselines (all negative, all positive).
  * Per challenge type: spoiler rows flagged (recall) and safe rows flagged (false-positive rate).
"""
import argparse, csv, json, math, random, re
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent          # research/rq1: inputs and outputs of this experiment
REPO = ROOT.parents[1]
IMDB_DEFAULT = REPO / "data" / "archive" / "IMDB_reviews.json"
SYNTHETIC = ROOT / "rq1_synthetic_test.csv"
REDDIT_TRAIN = ROOT / "rq1_reddit_training.csv"
SEED, PER_CLASS, MAX_FEATURES = 41, 2500, 25000
TOKEN = re.compile(r"(?u)\b\w+\b|[^\w\s]")
# Emoji presentation selectors and joiners carry no meaning on their own; without this,
# every "⚔️"-style emoji also emits one shared token that is identical across all emoji.
INVISIBLE = re.compile("[︎️‍]")


def tokens(text):
    words = TOKEN.findall(INVISIBLE.sub("", str(text).lower()))
    return words + [words[i] + "__" + words[i + 1] for i in range(len(words) - 1)]


# ---------------------------------------------------------------- data

def load_imdb(path):
    rng = random.Random(SEED)
    reservoirs = {0: [], 1: []}; seen = Counter()
    with path.open(encoding="utf-8") as f:
        for line in f:
            try: row = json.loads(line)
            except json.JSONDecodeError: continue
            label = row.get("is_spoiler")
            text = row.get("review_text")
            if not isinstance(label, bool) or not isinstance(text, str) or len(text) < 30: continue
            y = int(label); seen[y] += 1
            bucket = reservoirs[y]
            if len(bucket) < PER_CLASS: bucket.append((text, y))
            else:
                j = rng.randrange(seen[y])
                if j < PER_CLASS: bucket[j] = (text, y)
    if min(map(len, reservoirs.values())) < PER_CLASS:
        raise RuntimeError(f"Insufficient IMDb samples: {list(map(len, reservoirs.values()))}")
    rows = reservoirs[0] + reservoirs[1]; rng.shuffle(rows)
    return rows


def load_reddit_training():
    with REDDIT_TRAIN.open(encoding="utf-8-sig", newline="") as f:
        rows = list(csv.DictReader(f))
    if not rows or any(r.get("spoiler_label", "") not in {"0", "1"} for r in rows):
        raise RuntimeError("Reddit training file is missing spoiler annotations.")
    return [(r["text"], int(r["spoiler_label"])) for r in rows], rows


# ---------------------------------------------------------------- features

def vectorize_fit(groups, max_features=MAX_FEATURES):
    """Vocabulary = union of each source's most frequent terms; IDF over all training documents.

    With one source this is identical to a single top-k vocabulary. With IMDb + Reddit it keeps
    Reddit's terms, which a joint top-k would drop because IMDb holds ~97% of the documents.
    """
    docs_by_group = [[Counter(tokens(t)) for t in texts] for texts in groups]
    vocab = {}
    for docs in docs_by_group:
        df = Counter(k for d in docs for k in d)
        for w, _ in df.most_common(max_features): vocab.setdefault(w, len(vocab))
    all_docs = [d for docs in docs_by_group for d in docs]
    df = Counter(k for d in all_docs for k in d)
    idf = [0.0] * len(vocab)
    for w, i in vocab.items(): idf[i] = math.log((1 + len(all_docs)) / (1 + df[w])) + 1
    return vocab, idf


def vectorize(texts, vocab, idf):
    out = []
    for text in texts:
        counts = Counter(tokens(text)); row = {}
        for w, c in counts.items():
            i = vocab.get(w)
            if i is not None: row[i] = (1 + math.log(c)) * idf[i]
        norm = math.sqrt(sum(v * v for v in row.values())) or 1
        out.append({i: v / norm for i, v in row.items()})
    return out


def dot(a, b): return sum(v * b.get(i, 0) for i, v in a.items())


# ---------------------------------------------------------------- models (unchanged from the first report)

class NB:
    def fit(self, X, y):
        self.prior = [0, 0]; self.count = [defaultdict(float), defaultdict(float)]; self.total = [0., 0.]
        for x, label in zip(X, y):
            self.prior[label] += 1
            for i, v in x.items(): self.count[label][i] += v; self.total[label] += v
        self.v = max((i for row in self.count for i in row), default=0) + 1
        self.logprior = [math.log(n / len(y)) for n in self.prior]
        self.logprob = []
        for c in (0, 1): self.logprob.append({i: math.log((self.count[c].get(i, 0) + 1) / (self.total[c] + self.v)) for i in range(self.v)})
        return self

    def score(self, x): return [self.logprior[c] + sum(v * self.logprob[c].get(i, math.log(1 / (self.total[c] + self.v))) for i, v in x.items()) for c in (0, 1)]


class BernoulliNB:
    """Bernoulli Naive Bayes over binary unigram/bigram feature presence."""
    def fit(self, X, y):
        self.docs = [0, 0]; self.present = [defaultdict(int), defaultdict(int)]
        for x, label in zip(X, y):
            self.docs[label] += 1
            for i in x: self.present[label][i] += 1
        self.v = max((i for row in self.present for i in row), default=0) + 1
        self.logprior = [math.log(n / len(y)) for n in self.docs]
        self.log_absent = []; self.log_present = []
        for c in (0, 1):
            lp = []; la = []
            for i in range(self.v):
                p = (self.present[c].get(i, 0) + 1) / (self.docs[c] + 2)
                lp.append(math.log(p)); la.append(math.log1p(-p))
            self.log_present.append(lp); self.log_absent.append(la)
        self.base = [self.logprior[c] + sum(self.log_absent[c]) for c in (0, 1)]
        return self

    def score(self, x):
        return [self.base[c] + sum(self.log_present[c][i] - self.log_absent[c][i] for i in x if i < self.v) for c in (0, 1)]


class SGD:
    def __init__(self, loss, epochs=12, rate=.08, reg=1e-5): self.loss, self.epochs, self.rate, self.reg = loss, epochs, rate, reg

    def fit(self, X, y):
        self.w = defaultdict(float); self.b = 0.; rng = random.Random(SEED)
        order = list(range(len(y))); step = 0
        for _ in range(self.epochs):
            rng.shuffle(order)
            for ix in order:
                x = X[ix]; yy = 1 if y[ix] else -1; margin = yy * (dot(x, self.w) + self.b)
                grad = (1 / (1 + math.exp(min(35, max(-35, margin))))) if self.loss == 'log' else (1. if margin < 1 else 0.)
                eta = self.rate / math.sqrt(1 + step / 5000); step += 1
                for i, v in x.items(): self.w[i] = (1 - eta * self.reg) * self.w[i] + eta * grad * yy * v
                self.b += eta * grad * yy
        return self

    def score(self, x):
        z = dot(x, self.w) + self.b
        return [-z, z]


SPECS = [
    ("Multinomial NB", NB),
    ("Bernoulli NB", BernoulliNB),
    ("Logistic Regression (SGD)", lambda: SGD("log")),
    ("Linear SVM (hinge SGD)", lambda: SGD("hinge")),
]


def margin(model, x):
    s = model.score(x)
    return s[1] - s[0]


# ---------------------------------------------------------------- metrics

def confusion(y, pred):
    tp = sum(a == 1 and b == 1 for a, b in zip(y, pred)); fp = sum(a == 0 and b == 1 for a, b in zip(y, pred))
    fn = sum(a == 1 and b == 0 for a, b in zip(y, pred)); tn = len(y) - tp - fp - fn
    p = tp / (tp + fp) if tp + fp else 0; r = tp / (tp + fn) if tp + fn else 0
    return {"accuracy": (tp + tn) / len(y), "precision": p, "recall": r, "f1": 2 * p * r / (p + r) if p + r else 0,
            "tn": tn, "fp": fp, "fn": fn, "tp": tp}


def roc_auc(y, s):
    """Mann-Whitney rank statistic with tie correction."""
    order = sorted(range(len(s)), key=lambda i: s[i]); ranks = [0.] * len(s); i = 0
    while i < len(order):
        j = i
        while j < len(order) and s[order[j]] == s[order[i]]: j += 1
        for k in range(i, j): ranks[order[k]] = (i + j + 1) / 2
        i = j
    npos = sum(y); nneg = len(y) - npos
    if not npos or not nneg: return float("nan")
    return (sum(r for r, t in zip(ranks, y) if t) - npos * (npos + 1) / 2) / (npos * nneg)


def average_precision(y, s):
    order = sorted(range(len(s)), key=lambda i: -s[i]); hits = 0; total = 0.
    for rank, i in enumerate(order, 1):
        if y[i]: hits += 1; total += hits / rank
    return total / max(1, sum(y))


def bootstrap(y, s, fn, n, seed=SEED):
    rng = random.Random(seed); vals = []
    for _ in range(n):
        ix = [rng.randrange(len(y)) for _ in y]; yy = [y[i] for i in ix]
        if 0 < sum(yy) < len(yy): vals.append(fn(yy, [s[i] for i in ix]))
    vals.sort()
    return vals[int(.025 * len(vals))], vals[min(len(vals) - 1, int(.975 * len(vals)))]


def best_f1_threshold(y, s):
    """Threshold maximising F1 on (y, s); placed midway between neighbouring scores."""
    pairs = sorted(zip(s, y), reverse=True); npos = sum(y)
    best, best_t, tp = -1., math.inf, 0
    for k, (score, label) in enumerate(pairs):
        tp += label
        if k + 1 < len(pairs) and pairs[k + 1][0] == score: continue
        f1 = 2 * tp / (k + 1 + npos) if npos else 0
        if f1 > best:
            nxt = pairs[k + 1][0] if k + 1 < len(pairs) else score - 1
            best, best_t = f1, (score + nxt) / 2
    return best_t


def out_of_fold(make_model, X, y, groups, folds):
    """Stratified k-fold over unique source rows; copies of an oversampled row stay in one fold."""
    label_of = {}
    for g, t in zip(groups, y): label_of[g] = t
    rng = random.Random(SEED); fold_of = {}
    for t in (0, 1):
        ids = sorted(g for g, lab in label_of.items() if lab == t); rng.shuffle(ids)
        for k, g in enumerate(ids): fold_of[g] = k % folds
    scores = {}
    for f in range(folds):
        tr = [i for i in range(len(y)) if fold_of[groups[i]] != f]
        model = make_model().fit([X[i] for i in tr], [y[i] for i in tr])
        for i in range(len(y)):
            if fold_of[groups[i]] == f and groups[i] not in scores: scores[groups[i]] = margin(model, X[i])
    return scores, label_of


# ---------------------------------------------------------------- experiment

def build_conditions(imdb_rows, reddit_rows):
    imdb = [(t, y, ("imdb", i)) for i, (t, y) in enumerate(imdb_rows or [])]
    reddit = [(t, y, ("reddit", i)) for i, (t, y) in enumerate(reddit_rows)]
    conds = {}
    if imdb: conds["IMDb only"] = imdb
    conds["Reddit only"] = reddit
    if imdb:
        conds["IMDb + Reddit"] = imdb + reddit
        k = max(1, round(len(imdb) / len(reddit)))
        conds[f"IMDb + Reddit (Reddit x{k})"] = imdb + reddit * k
    return conds


def run(args):
    reddit_rows, annotation_rows = load_reddit_training()
    imdb_path = Path(args.imdb)
    imdb_rows = load_imdb(imdb_path) if imdb_path.exists() else None
    with SYNTHETIC.open(encoding="utf-8-sig", newline="") as f: synth = list(csv.DictReader(f))
    ys = [int(r["label"]) for r in synth]; texts = [r["text"] for r in synth]
    conds = build_conditions(imdb_rows, reddit_rows)

    results, scores, flags = {}, {}, {}
    for cond, train in conds.items():
        unique_imdb = list({g: t for t, _, g in train if g[0] == "imdb"}.values())
        unique_reddit = list({g: t for t, _, g in train if g[0] == "reddit"}.values())
        vocab, idf = vectorize_fit([g for g in (unique_imdb, unique_reddit) if g])
        Xtr = vectorize([t for t, _, _ in train], vocab, idf); ytr = [y for _, y, _ in train]
        groups = [g for _, _, g in train]; Xte = vectorize(texts, vocab, idf)
        coverage = sum(len(set(tokens(t)) & set(vocab)) / max(1, len(set(tokens(t)))) for t in texts) / len(texts)
        for name, make in SPECS:
            print(f"  {cond} :: {name}", flush=True)
            oof, label_of = out_of_fold(make, Xtr, ytr, groups, args.folds)
            in_domain = {}
            for src in ("imdb", "reddit"):
                gs = [g for g in oof if g[0] == src]
                if gs: in_domain[src] = roc_auc([label_of[g] for g in gs], [oof[g] for g in gs])
            # Tune on the training rows closest to the target domain: Reddit when present.
            tune = [g for g in oof if g[0] == "reddit"] or list(oof)
            threshold = best_f1_threshold([label_of[g] for g in tune], [oof[g] for g in tune])
            model = make().fit(Xtr, ytr)
            s = [margin(model, x) for x in Xte]
            scores[(cond, name)] = s
            flags[(cond, name)] = [int(v > threshold) for v in s]
            results[(cond, name)] = {
                "train_n": len(train), "coverage": coverage, "threshold": threshold, "in_domain": in_domain,
                "roc": roc_auc(ys, s), "roc_ci": bootstrap(ys, s, roc_auc, args.boot),
                "pr": average_precision(ys, s), "pr_ci": bootstrap(ys, s, average_precision, args.boot),
                "default": confusion(ys, [int(v > 0) for v in s]),
                "tuned": confusion(ys, flags[(cond, name)]),
            }

    write_predictions(synth, scores, flags)
    report = write_report(synth, ys, conds, results, flags, annotation_rows, imdb_path, imdb_rows is not None, args)
    print("\n" + report)


def write_predictions(synth, scores, flags):
    cols = []
    for key in scores: cols += [f"{key[0]} :: {key[1]} :: score", f"{key[0]} :: {key[1]} :: flagged"]
    with (ROOT / "rq1_predictions.csv").open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(synth[0].keys()) + cols); w.writeheader()
        for i, r in enumerate(synth):
            extra = {}
            for key in scores:
                extra[f"{key[0]} :: {key[1]} :: score"] = f"{scores[key][i]:.5f}"
                extra[f"{key[0]} :: {key[1]} :: flagged"] = flags[key][i]
            w.writerow({**r, **extra})


def fmt_conf(m): return f"{m['precision']:.2f} / {m['recall']:.2f} / {m['f1']:.2f} ({m['tn']}/{m['fp']}/{m['fn']}/{m['tp']})"


def write_report(synth, ys, conds, results, flags, annotation_rows, imdb_path, has_imdb, args):
    n1 = sum(ys); n0 = len(ys) - n1
    anno = Counter(int(r["spoiler_label"]) for r in annotation_rows)
    rel = defaultdict(Counter)
    for r in annotation_rows: rel[r["reddit_relevance_label"]][int(r["spoiler_label"])] += 1
    agree = sum(int(r["spoiler_label"]) == 1 - int(r["reddit_relevance_label"]) for r in annotation_rows) / len(annotation_rows)
    all_neg = confusion(ys, [0] * len(ys)); all_pos = confusion(ys, [1] * len(ys))
    L = ["# RQ1: conventional classifiers on the implicit-spoiler test set", "",
         f"Test set: `{SYNTHETIC.name}`, {len(ys)} rows ({n1} spoiler, {n0} non-spoiler). Spoiler is the positive class.", ""]
    if not has_imdb:
        shown = imdb_path.resolve().relative_to(REPO) if imdb_path.resolve().is_relative_to(REPO) else imdb_path.name
        L += [f"**IMDb conditions skipped:** `{shown}` was not found. Only the Reddit-only condition was run.", ""]
    L += ["## Data", "",
          f"- IMDb: balanced reservoir sample of {PER_CLASS:,} reviews per class (seed {SEED}) from `is_spoiler` labels." if has_imdb else "- IMDb: not available in this run.",
          f"- Reddit: {len(annotation_rows)} comments from 8 shows, re-labeled for spoilers by one AI annotator ({anno[1]} spoiler, {anno[0]} non-spoiler). Not yet checked by a second annotator.",
          f"- Label check: the new spoiler label equals the inverse of the original Reddit relevance label for {agree:.0%} of rows "
          f"(relevance 0: {rel['0'][1]}/{sum(rel['0'].values())} spoiler; relevance 1: {rel['1'][1]}/{sum(rel['1'].values())} spoiler). "
          "Because sampling was stratified on that label, it also fixed the class balance.",
          "- The combined conditions use the union of each source's top terms as vocabulary, so Reddit terms are not crowded out by IMDb. "
          "The `Reddit xk` condition repeats each Reddit row k times so Reddit carries about as much weight as IMDb.", "",
          "## Method", "",
          "- Features: lowercase unigrams and bigrams including punctuation and emoji, sublinear TF-IDF, L2-normalised.",
          "- Score: the model's log-odds (or margin) for spoiler. ROC-AUC and PR-AUC use this score and need no threshold.",
          f"- 95% intervals: {args.boot} bootstrap resamples of the test set.",
          "- Default rule: spoiler when score > 0 (the first report's rule).",
          f"- Tuned rule: threshold that maximises F1 on {args.folds}-fold out-of-fold training scores (Reddit rows when Reddit is in the training data). The test set is never used for tuning.",
          f"- In-domain AUC: the same out-of-fold scores, per source. It shows whether a model works on data like its training data.", "",
          "## Results", "",
          f"Trivial baselines: all non-spoiler: accuracy {all_neg['accuracy']:.3f}, F1 0.000. All spoiler: accuracy {all_pos['accuracy']:.3f}, F1 {all_pos['f1']:.3f}. "
          f"Random scores: ROC-AUC 0.50, PR-AUC {n1 / len(ys):.2f}.", "",
          "| Training data | Model | Train N | Test ROC-AUC [95% CI] | Test PR-AUC [95% CI] | Default rule P / R / F1 (TN/FP/FN/TP) | Tuned rule P / R / F1 (TN/FP/FN/TP) | In-domain CV AUC |",
          "|---|---|---:|---|---|---|---|---|"]
    for (cond, name), m in results.items():
        ind = ", ".join(f"{k} {v:.2f}" for k, v in m["in_domain"].items())
        L.append(f"| {cond} | {name} | {m['train_n']:,} | {m['roc']:.3f} [{m['roc_ci'][0]:.2f}, {m['roc_ci'][1]:.2f}] | "
                 f"{m['pr']:.3f} [{m['pr_ci'][0]:.2f}, {m['pr_ci'][1]:.2f}] | {fmt_conf(m['default'])} | {fmt_conf(m['tuned'])} | {ind} |")
    cov = {c: results[(c, SPECS[0][0])]["coverage"] for c in conds}
    L += ["", "Mean share of each test row's unique tokens found in the vocabulary: " + "; ".join(f"{c} {v:.1%}" for c, v in cov.items()) + ".", "",
          "## By challenge type (tuned rule, Logistic Regression)", "",
          "Spoiler rows: share flagged (recall, higher is better). Non-spoiler rows: share flagged (false-positive rate, lower is better).", "",
          "| Challenge type | Label | N | " + " | ".join(conds) + " |", "|---|---|---:|" + "---:|" * len(conds)]
    lr = SPECS[2][0]
    cells = sorted({(r["challenge_type"], int(r["label"])) for r in synth}, key=lambda c: (-c[1], c[0]))
    for typ, lab in cells:
        ix = [i for i, r in enumerate(synth) if r["challenge_type"] == typ and int(r["label"]) == lab]
        vals = " | ".join(f"{sum(flags[(c, lr)][i] for i in ix)}/{len(ix)}" for c in conds)
        L.append(f"| {typ} | {'spoiler' if lab else 'safe'} | {len(ix)} | {vals} |")
    L += ["", "## Limits", "",
          "- The test set is simulated: short, assistant-written sentences. It does not estimate performance on real Reddit comments.",
          "- Every spoiler in the test set is implicit, so the test cannot show whether implicit spoilers are harder than explicit ones. Add explicit spoilers as a control.",
          f"- With {n1} spoiler rows, intervals are wide: differences of one or two hits between conditions are not meaningful.",
          "- Reddit labels come from one AI annotator and closely follow the original relevance label; two human annotators should check a sample and report agreement (Cohen's kappa).",
          "- Test shows only partly overlap the Reddit training shows. A real test set should be split by show."]
    text = "\n".join(L) + "\n"
    (ROOT / "rq1_results.md").write_text(text, encoding="utf-8")
    return text


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--imdb", default=str(IMDB_DEFAULT), help="path to IMDB_reviews.json (JSON lines)")
    ap.add_argument("--folds", type=int, default=5)
    ap.add_argument("--boot", type=int, default=2000)
    run(ap.parse_args())
