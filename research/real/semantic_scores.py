"""Semantic "after tau?" feature for the real-data experiment (optional; needs `pip install fastembed`).

    node research/real/experiment.mjs --dump-semantic     # -> data/semantic/input.json
    python3 research/real/semantic_scores.py              # -> data/semantic/scores.json
    python3 research/real/semantic_scores.py --all-sources   # knowledge base = Wikipedia + Reddit summaries
    node research/real/experiment.mjs                     # picks the scores up as F_sem

F_sem(s, tau) = mean of the 3 best cosines between s and summary sentences of episodes after tau
              - mean of the 3 best cosines between s and summary sentences of episodes up to tau
Sentence embeddings: sentence-transformers/all-MiniLM-L6-v2 (384 dimensions, about 23 MB quantized; also runs in
the browser with transformers.js). Knowledge base: the Wikipedia summary sentences of the show, the part small enough
to ship with the extension (Kaguya-sama has none, so its F_sem is 0), or with --all-sources every summary source in the
catalog. Plot sentences (test P) are scored without their own episode, like F.
"""
import json, re, sys, time
from pathlib import Path
import numpy as np
from fastembed import TextEmbedding

REPO = Path(__file__).resolve().parents[2]
DATA = REPO / "data" / "semantic"
MODEL = "sentence-transformers/all-MiniLM-L6-v2"


def sentences(text, min_len=20):
    return [s.strip() for s in re.split(r"(?<=[.!?])\s+", text or "") if len(s.strip()) >= min_len]


def main():
    started = time.time()
    catalog = json.loads((REPO / "extension" / "episode_catalog.json").read_text(encoding="utf-8"))
    rows = json.loads((DATA / "input.json").read_text(encoding="utf-8"))
    model = TextEmbedding(MODEL, threads=2)
    def embed(texts):
        if not texts: return np.zeros((0, 384), dtype=np.float32)
        v = np.array(list(model.embed(texts, batch_size=64)), dtype=np.float32)
        return v / np.linalg.norm(v, axis=1, keepdims=True)
    shows = sorted({r["show"] for part in rows.values() for r in part})
    kb = {}
    for show in shows:
        sources = ["wikipedia", "reddit"] if "--all-sources" in sys.argv else ["wikipedia"]
        items = [(e["number"], s) for e in catalog["shows"][show]["episodes"] for src in sources for s in sentences((e.get("texts") or {}).get(src, ""))]
        kb[show] = (np.array([n for n, _ in items]), embed([s for _, s in items]))
    print(f"knowledge base: {sum(len(v[0]) for v in kb.values())} summary sentences ({time.time() - started:.0f}s)", flush=True)
    top3 = lambda x: float(np.sort(x)[-3:].mean()) if len(x) else 0.0
    scores = {}
    for part, items in rows.items():
        vectors = embed([r["text"] for r in items])
        for r, v in zip(items, vectors):
            eps, kv = kb[r["show"]]
            sims = kv @ v
            keep = eps != r["own"] if r.get("own") not in (None, "") else np.ones(len(eps), bool)
            scores[r["key"]] = top3(sims[keep & (eps > r["tau"])]) - top3(sims[keep & (eps <= r["tau"])])
        print(f"{part}: {len(items)} passages scored ({time.time() - started:.0f}s)", flush=True)
    (DATA / "scores.json").write_text(json.dumps(scores), encoding="utf-8")
    print(f"wrote {DATA / 'scores.json'}")


if __name__ == "__main__":
    main()
