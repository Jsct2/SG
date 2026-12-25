"""Step 4: build the experiment inputs and the extension catalog from data/clean. Reads data/clean and config only.

    python pipeline/04_build_dataset.py

Labels follow v4 (research/real/build_dataset.py), distant supervision from the commenters:
  * label 1: text hidden with >!...!< or [label](/s "text"), 5-60 words after cleaning;
  * label 0: an untagged comment, 5-60 words, from the "eval" half of v4's fixed hash split. The other half
    was reserved for fan text, which v4 never used; it is kept out here too so v5 samples like v4.
    Safe passages are length-matched to spoilers in 5-word bins, 3 per spoiler, seed 41.
Then, as in v4 (research/transfer/features.cjs): every copy of a repeated passage is removed, and passages
from the last included episode (no later plot) are dropped.

Outputs
  data/dataset/passages.jsonl     passage_id, show, overall_episode, text, label
  data/dataset/episodes.jsonl     the clean episode table of the included shows
  data/dataset/friends_test.jsonl comment_id, thread_id, text, kind (labels from research/transfer/friends.csv)
  data/dataset/stats.json         counts per show before and after each filter
  extension/episode_catalog.json  catalog the extension reads (Wikipedia text only)
"""
import csv
import hashlib
import random
import sys
from collections import Counter, defaultdict

from common import CATALOG, CLEAN, DATASET, ROOT, config, nicknames, read_jsonl, write_json, write_jsonl
from reddit_rules import clean, duplicate_key, half, spoiler_spans, words

SEED = 41
MIN_WORDS, MAX_WORDS = 5, 60
SAFE_PER_SPOILER = 3


def label_comments(cfg, comments, stats):
    rng = random.Random(SEED)
    by_show = defaultdict(list)
    for c in comments:
        by_show[c["show"]].append(c)
    units = []
    for show in cfg["shows"]:  # config order = v4 crawl order, so the shared RNG draws as in v4
        spoilers, safe = [], []
        for c in by_show.get(show, []):
            hidden = spoiler_spans(c["text"])
            if hidden:
                for k, span in enumerate(hidden):
                    text = clean(span)
                    if MIN_WORDS <= words(text) <= MAX_WORDS:
                        spoilers.append({"passage_id": f"{c['comment_id']}-s{k}", "show": show,
                                         "overall_episode": c["overall_episode"], "text": text, "label": 1})
                continue
            text = clean(c["text"])
            if words(text) < 3 or half(c["comment_id"]) == "model":
                continue
            if MIN_WORDS <= words(text) <= MAX_WORDS:
                safe.append({"passage_id": c["comment_id"], "show": show,
                             "overall_episode": c["overall_episode"], "text": text, "label": 0})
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
        elif u["overall_episode"] >= last[u["show"]]:
            stats[u["show"]]["dropped_no_later_episode"] += 1
        else:
            out.append(u)
            stats[u["show"]]["passages"] += 1
            stats[u["show"]]["tagged"] += u["label"]
    return out


def friends_test(cfg):
    entry = cfg["shows"]["friends"]
    comments = {(c["thread_id"], c["comment_id"]): c["text"] for c in read_jsonl(CLEAN / "friends_comments.jsonl")}
    out = []
    with (ROOT / entry["test_labels"]).open(encoding="utf-8") as f:
        for row in csv.DictReader(f):
            text = comments.get((row["thread"], row["id"]))
            if text is None or hashlib.sha256(text.encode()).hexdigest() != row["sha256"]:
                sys.exit(f"Friends test comment {row['id']} is missing or changed")
            out.append({"comment_id": row["id"], "thread_id": row["thread"], "text": text, "kind": row["label"]})
    return out


def catalog(cfg, episodes):
    names = nicknames()
    by_show = defaultdict(list)
    for e in episodes:
        by_show[e["show"]].append(e)
    shows = {}
    for show, entry in cfg["shows"].items():
        if show not in by_show:
            continue
        shows[show] = {"title": entry["title"], "aliases": entry["aliases"], "seasons": entry["seasons"],
                       "nicknames": names.get(show, {}),
                       "episodes": [{"number": e["overall_episode"], "title": e["title"], "texts": {"wikipedia": e["summary"]}}
                                    for e in sorted(by_show[show], key=lambda e: e["overall_episode"])]}
    return {"version": 2,
            "sources": {"wikipedia": "English Wikipedia episode tables at pinned revisions, CC BY-SA 4.0; "
                                     "see data/dataset/MANIFEST.json"},
            "shows": shows}


def main():
    cfg = config()
    episodes = read_jsonl(CLEAN / "episodes.jsonl")
    last = {}
    for e in episodes:
        last[e["show"]] = max(last.get(e["show"], 0), e["overall_episode"])
    stats = defaultdict(Counter)
    units = label_comments(cfg, read_jsonl(CLEAN / "comments.jsonl"), stats)
    passages = filter_units(units, last, stats)
    write_jsonl(DATASET / "passages.jsonl", passages)
    write_jsonl(DATASET / "episodes.jsonl", episodes)
    write_jsonl(DATASET / "friends_test.jsonl", friends_test(cfg))
    write_json(DATASET / "stats.json", {s: dict(c) for s, c in stats.items()})
    write_json(CATALOG, catalog(cfg, episodes), indent=None)
    tagged = sum(p["label"] for p in passages)
    print(f"Dataset: {len(passages)} passages ({tagged} tagged) from {len({p['show'] for p in passages})} shows; "
          f"catalog with {len(last)} shows")


if __name__ == "__main__":
    main()
