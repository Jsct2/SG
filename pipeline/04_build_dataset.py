"""Step 4: write data/shows/<show>/ in the PA-2/PA-3 layout, and the extension catalog. Reads cache/clean only.

    python pipeline/04_build_dataset.py

data/shows/<show>/
  summaries/<n>.txt          Wikipedia summary of episode n (every show)
  summaries.txt              episode  season  episode_in_season  revision_id  title
  training shows:
    training_dataset/<k>.txt one Reddit passage per file, numbered 1..N within the show
    training.txt             "1 <doc ids>" (spoiler-tagged) and "0 <doc ids>" (safe), as in PA-3
    training_index.txt       doc_id  episode  source_comment   (episode = thread episode, stands in for τ)
    dictionary.txt           t_index  term  df   every unigram and bigram of this show's training documents
  friends (test only):
    testing_dataset/<k>.txt  the 312 labelled comments, byte for byte
    testing.txt              "safe …", "explicit …", "implicit …", "unclear …" with doc ids
    testing_index.txt        doc_id  thread  comment_id
extension/episode_catalog.json  the catalog the extension reads (Wikipedia text only)

Documents of different shows never overlap, so adding the df columns of several shows' dictionaries gives
the exact df over those shows: a leave-one-show-out fold keeps the terms with df >= 5 over its training shows.
Friends has no dictionary: it must not shape the vocabulary.

Labels follow v4 (research/real/build_dataset.py at tag v4-final), distant supervision from the commenters:
  * 1: text hidden with >!...!< or [label](/s "text"), 5-60 words after cleaning;
  * 0: an untagged comment, 5-60 words, from the "eval" half of v4's fixed hash split. Safe passages are
    length-matched to spoilers in 5-word bins, 3 per spoiler, seed 41.
Then, as in v4, every copy of a repeated passage is removed, and so are passages from a show's last
included episode (no later plot to spoil).
"""
import csv
import hashlib
import json
import random
import shutil
import subprocess
import sys
from collections import Counter, defaultdict

from common import CATALOG, CLEAN, DATA, ROOT, config, nicknames, read_jsonl, write_json
from reddit_rules import clean, duplicate_key, half, spoiler_spans, words

SEED = 41
MIN_WORDS, MAX_WORDS = 5, 60
SAFE_PER_SPOILER = 3
SHOWS = DATA / "shows"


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
    """[(term, df)] for every unigram and bigram, tokenized by the model's SpoilerCore.lexicalTokens."""
    run = subprocess.run(["node", str(ROOT / "pipeline" / "tokenize.cjs")], check=True, capture_output=True,
                         text=True, input="".join(json.dumps(t, ensure_ascii=False) + "\n" for t in texts))
    df = Counter()
    for line in run.stdout.splitlines():
        tokens = json.loads(line)
        df.update(set(tokens) | {f"{a} {b}" for a, b in zip(tokens, tokens[1:])})
    return sorted(df.items())


def write_table(path, header, rows):
    path.write_text("\t".join(header) + "\n" + "".join("\t".join(map(str, r)) + "\n" for r in rows), encoding="utf-8")


def write_classes(path, names, members):
    path.write_text("".join(f"{n} " + " ".join(map(str, members[n])) + "\n" for n in names), encoding="utf-8")


def write_documents(folder, texts):
    folder.mkdir(parents=True)
    for i, text in enumerate(texts, 1):
        (folder / f"{i}.txt").write_text(text, encoding="utf-8")


def friends_test(cfg):
    entry = cfg["shows"]["friends"]
    comments = {(c["thread_id"], c["comment_id"]): c["text"] for c in read_jsonl(CLEAN / "friends_comments.jsonl")}
    rows = []
    with (ROOT / entry["test_labels"]).open(encoding="utf-8") as f:
        for row in csv.DictReader(f):
            text = comments.get((row["thread"], row["id"]))
            if text is None or hashlib.sha256(text.encode()).hexdigest() != row["sha256"]:
                sys.exit(f"Friends test comment {row['id']} is missing or changed")
            rows.append({**row, "text": text})
    return rows


def catalog(cfg, episodes):
    names = nicknames()
    shows = {}
    for show, entry in cfg["shows"].items():
        if episodes[show]:
            shows[show] = {"title": entry["title"], "aliases": entry["aliases"], "seasons": entry["seasons"],
                           "nicknames": names.get(show, {}),
                           "episodes": [{"number": e["overall_episode"], "title": e["title"],
                                         "texts": {"wikipedia": e["summary"]}} for e in episodes[show]]}
    return {"version": 2, "sources": {"wikipedia": "English Wikipedia episode tables at pinned revisions, "
                                                    "CC BY-SA 4.0; see data/shows/<show>/summaries.txt"},
            "shows": shows}


def main():
    cfg = config()
    episodes = defaultdict(list)
    for e in read_jsonl(CLEAN / "episodes.jsonl"):
        episodes[e["show"]].append(e)
    for eps in episodes.values():
        eps.sort(key=lambda e: e["overall_episode"])
    last = {show: eps[-1]["overall_episode"] for show, eps in episodes.items()}
    stats = defaultdict(Counter)
    docs = filter_units(label_comments(cfg, read_jsonl(CLEAN / "comments.jsonl"), stats), last, stats)

    if SHOWS.exists():
        shutil.rmtree(SHOWS)  # generated output only: rebuilt from cache/clean every run
    test = []
    for show, entry in cfg["shows"].items():
        folder = SHOWS / show
        write_documents(folder / "summaries", [])
        for e in episodes[show]:
            (folder / "summaries" / f"{e['overall_episode']}.txt").write_text(e["summary"], encoding="utf-8")
        write_table(folder / "summaries.txt", ["episode", "season", "episode_in_season", "revision_id", "title"],
                    [(e["overall_episode"], e["season"], e["episode"], e["revision_id"], e["title"])
                     for e in episodes[show]])
        if entry["role"] == "train":
            mine = [d for d in docs if d["show"] == show]
            write_documents(folder / "training_dataset", [d["text"] for d in mine])
            classes = defaultdict(list)
            for i, d in enumerate(mine, 1):
                classes[d["label"]].append(i)
            write_classes(folder / "training.txt", (1, 0), classes)
            write_table(folder / "training_index.txt", ["doc_id", "episode", "source_comment"],
                        [(i, d["episode"], d["source"]) for i, d in enumerate(mine, 1)])
            write_table(folder / "dictionary.txt", ["t_index", "term", "df"],
                        [(i, t, n) for i, (t, n) in enumerate(dictionary([d["text"] for d in mine]), 1)])
        elif entry["role"] == "test":
            test = friends_test(cfg)
            write_documents(folder / "testing_dataset", [r["text"] for r in test])
            kinds = defaultdict(list)
            for i, r in enumerate(test, 1):
                kinds[r["label"]].append(i)
            write_classes(folder / "testing.txt", ("safe", "explicit", "implicit", "unclear"), kinds)
            write_table(folder / "testing_index.txt", ["doc_id", "thread", "comment_id"],
                        [(i, r["thread"], r["id"]) for i, r in enumerate(test, 1)])

    write_json(CLEAN / "stats.json", {s: dict(c) for s, c in stats.items()})
    write_json(CATALOG, catalog(cfg, episodes), indent=None)
    print(f"data/shows: {len(docs)} training documents ({sum(d['label'] for d in docs)} tagged), "
          f"{sum(map(len, episodes.values()))} summaries, {len(test)} test documents")


if __name__ == "__main__":
    main()
