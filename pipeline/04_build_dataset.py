"""Step 4: write the training data in the PA-2/PA-3 layout, and the extension catalog. Reads cache/clean only.

    python pipeline/04_build_dataset.py

data/
  documents/1.txt … N.txt      one Reddit passage per file (the training documents)
  documents.txt                doc_id, show, episode, source comment, one line per document
  training.txt                 class ID followed by its document IDs (1 = spoiler-tagged, 0 = safe), as in PA-3
  dictionary.txt               t_index, term, df: unigrams and bigrams from the model's tokenizer in 5+ documents
  summaries/<show>/<n>.txt     Wikipedia summary of episode n (what the timeline features compare against)
  summaries.txt                show, episode, season, episode in season, revision, title
  test/1.txt … 312.txt         Friends comments, unchanged (test only)
  test.txt                     class name followed by its test document IDs (safe, explicit, implicit, unclear)
extension/episode_catalog.json the catalog the extension reads (Wikipedia text only)

Labels follow v4 (research/real/build_dataset.py), distant supervision from the commenters:
  * 1: text hidden with >!...!< or [label](/s "text"), 5-60 words after cleaning;
  * 0: an untagged comment, 5-60 words, from the "eval" half of v4's fixed hash split (the other half was
    reserved for fan text, which v4 never used). Safe passages are length-matched to spoilers in 5-word
    bins, 3 per spoiler, seed 41.
Then, as in v4 (research/transfer/features.cjs), every copy of a repeated passage is removed, and so are
passages from a show's last included episode (no later plot to spoil).
"""
import csv
import hashlib
import json
import random
import shutil
import subprocess
import sys
from collections import Counter, defaultdict

from common import CATALOG, CLEAN, DATA, ROOT, config, nicknames, read_jsonl, write_json, write_jsonl
from reddit_rules import clean, duplicate_key, half, spoiler_spans, words

SEED = 41
MIN_WORDS, MAX_WORDS = 5, 60
SAFE_PER_SPOILER = 3
MIN_DF = 5  # same as the model's vocabulary (research/transfer/experiment.py, min_df=5)


def label_comments(cfg, comments, stats):
    rng = random.Random(SEED)
    by_show = defaultdict(list)
    for c in comments:
        by_show[c["show"]].append(c)
    units = []
    for show in cfg["shows"]:  # config order, so the shared RNG draws the same way every run
        spoilers, safe = [], []
        for c in by_show.get(show, []):
            hidden = spoiler_spans(c["text"])
            if hidden:
                for k, span in enumerate(hidden):
                    text = clean(span)
                    if MIN_WORDS <= words(text) <= MAX_WORDS:
                        spoilers.append({"source": f"{c['comment_id']}-s{k}", "show": show,
                                         "episode": c["overall_episode"], "text": text, "label": 1})
                continue
            text = clean(c["text"])
            if words(text) < 3 or half(c["comment_id"]) == "model":
                continue
            if MIN_WORDS <= words(text) <= MAX_WORDS:
                safe.append({"source": c["comment_id"], "show": show,
                             "episode": c["overall_episode"], "text": text, "label": 0})
        bins = lambda u: min(words(u["text"]) // 5, 11)
        want = Counter(bins(u) for u in spoilers)
        pool = defaultdict(list)
        for u in safe:
            pool[bins(u)].append(u)
        chosen = []
        for b, n in want.items():
            rng.shuffle(pool[b])
            chosen += pool[b][: n * SAFE_PER_SPOILER]
        units += spoilers + chosen
        if by_show.get(show):
            stats[show].update(comments=len(by_show[show]), tagged_spans=len(spoilers), safe_pool=len(safe),
                               safe_kept=len(chosen))
    return units


def filter_units(units, last, stats):
    keys = Counter(duplicate_key(u["text"]) for u in units)
    out = []
    for u in units:
        if keys[duplicate_key(u["text"])] > 1:
            stats[u["show"]]["dropped_repeated"] += 1
        elif u["episode"] >= last[u["show"]]:
            stats[u["show"]]["dropped_no_later_episode"] += 1
        else:
            out.append(u)
            stats[u["show"]]["documents"] += 1
            stats[u["show"]]["tagged"] += u["label"]
    return out


def dictionary(texts):
    """[(term, df)] for unigrams and bigrams in MIN_DF+ documents, tokenized by SpoilerCore.lexicalTokens."""
    run = subprocess.run(["node", str(ROOT / "pipeline" / "tokenize.cjs")], check=True, capture_output=True,
                         text=True, input="".join(json.dumps(t, ensure_ascii=False) + "\n" for t in texts))
    df = Counter()
    for line in run.stdout.splitlines():
        tokens = json.loads(line)
        df.update(set(tokens) | {f"{a} {b}" for a, b in zip(tokens, tokens[1:])})
    return sorted((t, n) for t, n in df.items() if n >= MIN_DF)


def write_lines(path, header, rows):
    path.write_text("\t".join(header) + "\n" + "".join("\t".join(map(str, r)) + "\n" for r in rows), encoding="utf-8")


def write_documents(folder, texts):
    if folder.exists():
        shutil.rmtree(folder)  # generated output only: rebuilt from cache/clean every run
    folder.mkdir(parents=True)
    for i, text in enumerate(texts, 1):
        (folder / f"{i}.txt").write_text(text + "\n", encoding="utf-8")


def friends_test(cfg):
    entry = cfg["shows"]["friends"]
    comments = {(c["thread_id"], c["comment_id"]): c["text"] for c in read_jsonl(CLEAN / "friends_comments.jsonl")}
    rows = []
    with (ROOT / entry["test_labels"]).open(encoding="utf-8") as f:
        for row in csv.DictReader(f):
            text = comments.get((row["thread"], row["id"]))
            if text is None or hashlib.sha256(text.encode()).hexdigest() != row["sha256"]:
                sys.exit(f"Friends test comment {row['id']} is missing or changed")
            rows.append((row["label"], text))
    return rows


def catalog(cfg, episodes):
    names = nicknames()
    by_show = defaultdict(list)
    for e in episodes:
        by_show[e["show"]].append(e)
    shows = {}
    for show, entry in cfg["shows"].items():
        if show in by_show:
            shows[show] = {"title": entry["title"], "aliases": entry["aliases"], "seasons": entry["seasons"],
                           "nicknames": names.get(show, {}),
                           "episodes": [{"number": e["overall_episode"], "title": e["title"],
                                         "texts": {"wikipedia": e["summary"]}} for e in by_show[show]]}
    return {"version": 2, "sources": {"wikipedia": "English Wikipedia episode tables at pinned revisions, "
                                                    "CC BY-SA 4.0; see data/summaries.txt and data/MANIFEST.json"},
            "shows": shows}


def main():
    cfg = config()
    episodes = sorted(read_jsonl(CLEAN / "episodes.jsonl"), key=lambda e: (list(cfg["shows"]).index(e["show"]),
                                                                           e["overall_episode"]))
    last = {}
    for e in episodes:
        last[e["show"]] = max(last.get(e["show"], 0), e["overall_episode"])
    stats = defaultdict(Counter)
    docs = filter_units(label_comments(cfg, read_jsonl(CLEAN / "comments.jsonl"), stats), last, stats)

    DATA.mkdir(exist_ok=True)
    write_documents(DATA / "documents", [d["text"] for d in docs])
    write_lines(DATA / "documents.txt", ["doc_id", "show", "episode", "source_comment"],
                [(i, d["show"], d["episode"], d["source"]) for i, d in enumerate(docs, 1)])
    classes = defaultdict(list)
    for i, d in enumerate(docs, 1):
        classes[d["label"]].append(i)
    (DATA / "training.txt").write_text("".join(f"{c} " + " ".join(map(str, classes[c])) + "\n" for c in (1, 0)),
                                       encoding="utf-8")
    write_lines(DATA / "dictionary.txt", ["t_index", "term", "df"],
                [(i, t, n) for i, (t, n) in enumerate(dictionary([d["text"] for d in docs]), 1)])

    if (DATA / "summaries").exists():
        shutil.rmtree(DATA / "summaries")
    for e in episodes:
        path = DATA / "summaries" / e["show"] / f"{e['overall_episode']}.txt"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(e["summary"] + "\n", encoding="utf-8")
    write_lines(DATA / "summaries.txt", ["show", "episode", "season", "episode_in_season", "revision_id", "title"],
                [(e["show"], e["overall_episode"], e["season"], e["episode"], e["revision_id"], e["title"])
                 for e in episodes])

    test = friends_test(cfg)
    write_documents(DATA / "test", [text for _, text in test])
    kinds = defaultdict(list)
    for i, (kind, _) in enumerate(test, 1):
        kinds[kind].append(i)
    (DATA / "test.txt").write_text("".join(f"{k} " + " ".join(map(str, kinds[k])) + "\n"
                                           for k in ("safe", "explicit", "implicit", "unclear")), encoding="utf-8")

    write_json(CLEAN / "stats.json", {s: dict(c) for s, c in stats.items()})
    write_json(CATALOG, catalog(cfg, episodes), indent=None)
    print(f"data/: {len(docs)} documents ({len(classes[1])} tagged) from {len({d['show'] for d in docs})} shows, "
          f"{len(episodes)} summaries, {len(test)} test documents")


if __name__ == "__main__":
    main()
