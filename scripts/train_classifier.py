"""Train a small local SpoilerGuard classifier from the hand-labeled corpus."""
import json, math, random, re
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CORPUS = ROOT / "data" / "archive" / "IMDB_reviews.json"
OUTPUT = ROOT / "extension" / "model.js"
TOKEN_RE = re.compile(r"(?u)\b\w\w+\b")

def features(text):
    words = TOKEN_RE.findall(text.lower())
    return words + [words[i] + " " + words[i + 1] for i in range(len(words) - 1)]

def main():
    samples = {False: [], True: []}
    seen = {False: 0, True: 0}
    rng = random.Random(42)
    with CORPUS.open(encoding="utf-8", errors="replace") as source:
        for line in source:
            try:
                record = json.loads(line)
                label = bool(record["is_spoiler"])
                text = record["review_text"]
            except (json.JSONDecodeError, KeyError, TypeError):
                continue
            seen[label] += 1
            bucket = samples[label]
            if len(bucket) < 5000:
                bucket.append(text)
            else:
                position = rng.randrange(seen[label])
                if position < len(bucket):
                    bucket[position] = text
    docs, labels = [], []
    for label in (False, True):
        docs.extend(Counter(features(text)) for text in samples[label])
        labels.extend([int(label)] * len(samples[label]))
    df = Counter()
    for doc in docs:
        df.update(doc.keys())
    vocab = [term for term, _ in df.most_common(20000)]
    ids = {term: i for i, term in enumerate(vocab)}
    idf = [math.log((1 + len(docs)) / (1 + df[t])) + 1 for t in vocab]
    vectors = []
    for doc in docs:
        vec = [(ids[t], n * idf[ids[t]]) for t, n in doc.items() if t in ids]
        norm = math.sqrt(sum(v * v for _, v in vec)) or 1
        vectors.append([(i, v / norm) for i, v in vec])
    w, accum = [0.] * len(vocab), [1e-8] * len(vocab)
    bias, bias_accum = 0., 1e-8
    order, rng = list(range(len(docs))), random.Random(42)
    for _ in range(18):
        rng.shuffle(order)
        for j in order:
            vec = vectors[j]
            score = bias + sum(w[i] * v for i, v in vec)
            p = 1 / (1 + math.exp(-max(-30, min(30, score))))
            err = p - labels[j]
            bias_accum += err * err
            bias -= .15 * err / math.sqrt(bias_accum)
            for i, v in vec:
                grad = err * v + .0003 * w[i]
                accum[i] += grad * grad
                w[i] -= .15 * grad / math.sqrt(accum[i])
    model = {"version": 1, "source": "IMDB_reviews.json (balanced reservoir sample)",
             "documents": len(docs), "threshold": .78, "vocabulary": vocab,
             "idf": [round(x, 6) for x in idf], "weights": [round(x, 6) for x in w],
             "bias": round(bias, 6)}
    OUTPUT.write_text("globalThis.SG_MODEL=globalThis.SG_MODEL||" + json.dumps(model, ensure_ascii=False, separators=(",", ":")) + ";\n", encoding="utf-8")
    print(f"Wrote {OUTPUT.name}: {len(docs)} comments, {len(vocab)} features")

if __name__ == "__main__":
    main()
