"""Nested group evaluation. Friends is scored only after fitting and threshold selection."""
import argparse
import json
import subprocess
from pathlib import Path

import numpy as np
from scipy.sparse import hstack
from scipy.special import expit
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, precision_recall_curve, roc_auc_score
from sklearn.model_selection import GroupKFold
from sklearn.naive_bayes import BernoulliNB, MultinomialNB
from sklearn.svm import LinearSVC
from threadpoolctl import threadpool_limits

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
OUT = HERE / "output"  # git-ignored: features, predictions and unexported model
CONTEXT = ("contrast", "future", "past", "newPairs", "oldPairs", "newWords", "oldWords")
BASE = "Logistic regression"
COMPACT = "Compact text"
HYBRID = "Text + timeline"
JOINT = "Joint training"
FINAL = "Gated timeline (extension)"
PRIOR = {"v2Text": "v2 without Friends catalog", "v2Catalog": "v2 with Friends catalog",
         "legacy": "Previous local model (v3)"}
PLOT_WEIGHT = 0.1


def threshold(y, scores):
    # Strictly greater than cutoff in the browser. Respect tied scores.
    p, r, cuts = precision_recall_curve(y, scores)
    i = np.argmax(2 * p[:-1] * r[:-1] / np.maximum(p[:-1] + r[:-1], 1e-12))
    return (cuts[i - 1] + cuts[i]) / 2 if i else cuts[0] - 1e-9


def metrics(y, s, cutoff):
    flagged = s > cutoff
    tp = int(y[flagged].sum())
    fp = int(flagged.sum() - tp)
    pos = int(y.sum())
    return np.array([roc_auc_score(y, s), average_precision_score(y, s),
                     tp / max(tp + fp, 1), tp / pos, 2 * tp / (pos + tp + fp), fp / (len(y) - pos)])


def logistic():
    return LogisticRegression(C=1, solver="liblinear", random_state=41, max_iter=500)


class Experiment:
    def __init__(self, rows):
        self.rows = rows
        self.show = np.array([u["show"] for u in rows])
        self.kind = np.array([u["kind"] for u in rows])
        self.y = np.array([u["label"] for u in rows])
        self.text = np.array([" ".join(u["tokens"]) for u in rows])
        self.ctx = np.array([[u["timeline"][k] for k in CONTEXT] for u in rows])
        # Direction-free overlap measures whether a passage reads like a plot sentence.
        _, future, past, new_pairs, old_pairs, new_words, old_words = self.ctx.T
        self.overlap = np.column_stack([future + past, new_pairs + old_pairs, new_words + old_words])
        self.known = np.array([u["timeline"]["known"] > 0 for u in rows])
        self.reddit = self.kind == "R"
        self.plot = self.kind == "P"
        self.series = sorted(set(self.show[self.reddit]))
        self.eligible = [s for s in self.series if self.y[self.reddit & (self.show == s)].sum() >= 30]
        assert "friends" not in self.series

    def fit(self, train, test, export=False):
        # Every vectorizer, including its IDF and vocabulary, sees only training Reddit.
        r = self.reddit & train
        scores = {}
        for minimum in (1, 5):
            vec = TfidfVectorizer(tokenizer=str.split, token_pattern=None, lowercase=False,
                                  ngram_range=(1, 2), sublinear_tf=True, max_features=25000, min_df=minimum)
            vec.fit(self.text[r])
            x = vec.transform(self.text)
            if minimum == 1 and test.any():
                for name, model in [("Multinomial NB", MultinomialNB()), ("Bernoulli NB", BernoulliNB()),
                                    (BASE, logistic()), ("Linear SVM", LinearSVC(random_state=41))]:
                    model.fit(x[r], self.y[r])
                    if hasattr(model, "decision_function"):
                        scores[name] = model.decision_function(x[test])
                    else:
                        lp = model.predict_log_proba(x[test])
                        scores[name] = lp[:, 1] - lp[:, 0]
        if test.any():
            scores[COMPACT] = logistic().fit(x[r], self.y[r]).decision_function(x[test])
        augmented = hstack([x, self.ctx], format="csr")
        model = logistic().fit(augmented[r], self.y[r])
        p = train & self.plot
        timing = logistic().fit(self.ctx[p], self.y[p])
        gate = logistic().fit(self.overlap[train], self.plot[train])
        if test.any():
            joint = logistic().fit(augmented[train], self.y[train],
                                   sample_weight=np.where(self.reddit[train], 1., PLOT_WEIGHT))
            scores[JOINT] = joint.decision_function(augmented[test])
            scores[HYBRID] = model.decision_function(augmented[test])
            trust = gate.predict_proba(self.overlap[test])[:, 1]
            log_future = timing.predict_log_proba(self.ctx[test])[:, 1]
            scores[FINAL] = scores[HYBRID] + trust * log_future
            # Abstentions must tie for ranking, regardless of their timing evidence.
            evidence = self.known[test] & (x[test].getnnz(axis=1) > 0)
            for name in (HYBRID, JOINT, FINAL):
                scores[name][~evidence] = -100.
        if export:
            coef = model.coef_[0]
            self.model = dict(version=4, bias=float(model.intercept_[0]),
                              timeline=dict(zip(CONTEXT, coef[-len(CONTEXT):])),
                              timing=dict(zip(CONTEXT, timing.coef_[0])), timingBias=float(timing.intercept_[0]),
                              gate=gate.coef_[0].tolist(), gateBias=float(gate.intercept_[0]),
                              terms={str(t): [round(idf, 7), round(c, 7)] for t, idf, c in
                                     zip(vec.get_feature_names_out(), vec.idf_, coef)})
        return scores

    def evaluate(self, held):
        train = np.isin(self.show, [s for s in self.series if s != held])
        test = self.show == held
        # Nested three-fold split. A particular show cannot straddle inner train and validation.
        tr = np.flatnonzero(train & self.reddit)
        oof = {}
        for _, val in GroupKFold(3).split(tr, groups=self.show[tr]):
            validation = np.isin(self.show, self.show[tr[val]])
            for name, values in self.fit(train & ~validation, validation & self.reddit).items():
                oof.setdefault(name, np.full(len(tr), np.nan))[val] = values
        assert all(np.isfinite(s).all() for s in oof.values())
        cuts = {n: threshold(self.y[tr], s) for n, s in oof.items()}
        final = held == "friends"
        scores = self.fit(train, test, export=final)
        if final:
            self.model["threshold"] = float(expit(cuts[FINAL]))
            if test.any():
                for field, name in PRIOR.items():
                    scores[name] = np.array([self.rows[i][field] for i in np.flatnonzero(test)])
                    cuts[name] = 0.  # historical scores are stored as score minus cutoff
        result = {}
        for name, values in scores.items():
            result[name] = {}
            subsets = {"R": self.reddit[test], "P": self.plot[test]} if not final else {
                "all": np.ones(test.sum(), dtype=bool),
                "implicit": self.kind[test] != "explicit",
                "explicit": self.kind[test] != "implicit",
            }
            for key, mask in subsets.items():
                if mask.any():
                    result[name][key] = metrics(self.y[test][mask], values[mask], cuts[name])
        if final:
            self.predictions = [{**self.rows[i], "score": float(expit(scores[FINAL][j]))}
                                for j, i in enumerate(np.flatnonzero(test))]
        return result


def table(results):
    lines = ["| Model | ROC-AUC | AP | Precision | Recall | F1 | False positive rate |",
             "|---|---:|---:|---:|---:|---:|---:|"]
    for name, vals in results.items():
        lines.append("| " + name + " | " + " | ".join(f"{v:.3f}" for v in vals) + " |")
    return lines


def report(exp, results, friends):
    lines = ["# Real comments and viewing progress (v4)", "",
             "[中文報告與數學推導](../REPORT.md) · [Chrome 實測與模型比較](../../output/pdf/friends-chrome-demo.pdf)", "",
             "These results use the [included data](v4/README.md). "
             "Five passages had account mentions replaced before rerunning the comparisons.", "",
             "For a recognized show the extension uses $s=\\sigma(m+g\\log q)$. "
             "The Reddit classifier supplies the margin $m$, the timing model estimates future plot $q$, "
             "and summary overlap controls the gate $g$. The correction can only reduce the margin.", "",
             f"After removing repeats and threads without a later episode, the training pool has {exp.reddit.sum():,} "
             f"Reddit passages ({exp.y[exp.reddit].sum():,} tagged) from {len(exp.series)} shows. "
             f"The auxiliary task uses {exp.plot.sum():,} summary–cutoff pairs. "
             "New thresholds maximize F1 on inner out-of-show Reddit predictions. "
             "AP means average precision. See [protocol and limitations](README.md).", ""]
    for key, title in [("R", "Reddit spoiler tags"), ("P", "Future versus watched plot")]:
        lines += [f"## {title}", "", f"Unweighted means over {len(results)} held-out shows with at least 30 tagged passages each.", ""]
        mean = {name: np.mean([fold[name][key] for fold in results.values()], axis=0)
                for name in next(iter(results.values()))}
        lines += table(mean) + [""]
    lines += ["## Per-show Reddit results", "",
              "| Test show | Tagged / total | Text LR AUC | Gated AUC | Text LR F1 | Gated F1 |",
              "|---|---:|---:|---:|---:|---:|"]
    for show, fold in results.items():
        r = exp.reddit & (exp.show == show)
        a, b = fold[BASE]["R"], fold[FINAL]["R"]
        lines.append(f"| {show} | {exp.y[r].sum()} / {r.sum()} | {a[0]:.3f} | {b[0]:.3f} | {a[4]:.3f} | {b[4]:.3f} |")
    diffs = np.array([fold[FINAL]["R"] - fold[BASE]["R"] for fold in results.values()])
    draws = np.random.default_rng(41).integers(len(diffs), size=(10000, len(diffs)))
    lo, hi = np.quantile(diffs[draws].mean(axis=1), [0.025, 0.975], axis=0)
    lines += ["", "Paired differences from logistic regression with descriptive 95% show-bootstrap intervals (10,000 draws)", ""]
    for k, name in [(0, "ROC-AUC"), (1, "AP"), (4, "F1")]:
        lines.append(f"- {name} {diffs[:, k].mean():+.3f} [{lo[k]:+.3f}, {hi[k]:+.3f}]")
    if exp.predictions:
        lines += ["", "## Friends after season one", "",
                  "One AI annotator assigned the labels before scoring. All models use the same comments, with the same "
                  "223 controls for both subtypes. The 22 unclear comments are excluded. These are exploratory results.", ""]
        for key, title in [("all", "All 67 later plot references"), ("implicit", "29 indirect references"),
                           ("explicit", "38 explicit references")]:
            lines += ["### " + title, ""] + table({n: vals[key] for n, vals in friends.items()}) + [""]
        lines += ["### Separating catalog coverage from the model change", "",
                  "The original v2 (4fb2ebd) had no Friends catalog. The second v2 run adds the same "
                  "236 episodes and aliases as v4, activating v2’s progress rule. Each model keeps its "
                  "own threshold. These are scoring decisions before browser filtering.", "",
                  "| Label | v2 text only | v2 with catalog | v3 | v4 | Total |", "|---|---:|---:|---:|---:|---:|"]
        for kind in ("implicit", "explicit", "safe"):
            rows = [u for u in exp.predictions if u["kind"] == kind]
            counts = " | ".join(str(sum(u[field] > 0 for u in rows)) for field in PRIOR)
            lines.append(f"| {kind} | {counts} | "
                         f"{sum(u['score'] > exp.model['threshold'] for u in rows)} | {len(rows)} |")
    lines += ["", f"Final model threshold {exp.model['threshold']:.6f} using {len(exp.model['terms']):,} lexical features. "
              "These are scorer results before the browser skips very short blocks."]
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--friends", action="store_true", help="Also evaluate the frozen Friends sample")
    parser.add_argument("--export", action="store_true", help="Update the browser model and results in the repository")
    args = parser.parse_args()
    subprocess.run(["node", str(HERE / "features.cjs")] + (["--friends"] if args.friends else []), check=True)
    exp = Experiment([json.loads(line) for line in (OUT / "transfer.jsonl").read_text(encoding="utf-8").splitlines()])
    results = {}
    for show in exp.eligible:
        results[show] = exp.evaluate(show)
        print("Held out", show, flush=True)
    case = exp.evaluate("friends")
    output = report(exp, results, case)
    print(output)
    model = "// Generated by model/experiment.py\n" + "globalThis.SG_TRANSFER_MODEL = " + json.dumps(
        exp.model, ensure_ascii=False, separators=(",", ":")) + ";\n"
    (OUT / "transfer_model.js").write_text(model, encoding="utf-8")
    if args.friends:
        (OUT / "friends_predictions.json").write_text(json.dumps(exp.predictions), encoding="utf-8")
    (OUT / "transfer_results.md").write_text(output, encoding="utf-8")
    if args.export:
        (ROOT / "extension/transfer_model.js").write_text(model, encoding="utf-8")
        if args.friends:
            (HERE / "results.md").write_text(output, encoding="utf-8")


if __name__ == "__main__":
    with threadpool_limits(limits=1):
        main()
