"""Step 5: check the clean tables, the dataset and the catalog, then write data/dataset/MANIFEST.json.

    python pipeline/05_validate.py

Fails (exit 1, listing every problem) on: gaps or duplicate episode numbers, empty or very short summaries,
non-Wikipedia episode text, duplicate passages, labels other than 0/1, passages outside the catalog range,
Friends in the training data, leftover usernames or u/ handles, or a catalog that differs from data/clean.
The MANIFEST is written only when every check passes.
"""
import re
import sys
from collections import Counter, defaultdict

from common import CATALOG, CLEAN, DATASET, config, now, read_json, read_jsonl, rel, sha256, write_json
from reddit_rules import duplicate_key

HANDLE = re.compile(r"(?<!\w)/?u/(?!anon[0-9a-f]{8}\b)[\w-]+", re.I)


def check_episodes(episodes, cfg, problems):
    by_show = defaultdict(list)
    for e in episodes:
        by_show[e["show"]].append(e)
    minimum = cfg.get("summary_min_words", 30)
    for show, rows in by_show.items():
        numbers = [e["overall_episode"] for e in rows]
        dupes = [n for n, k in Counter(numbers).items() if k > 1]
        if dupes:
            problems.append(f"{show}: duplicate episode numbers {dupes}")
        gaps = sorted(set(range(1, max(numbers) + 1)) - set(numbers))
        if gaps:
            problems.append(f"{show}: missing episodes {gaps}")
        for e in rows:
            n = len(e["summary"].split())
            if n < minimum:
                problems.append(f"{show} E{e['overall_episode']}: summary has {n} words (minimum {minimum})")
            if not e["source_url"].startswith("https://en.wikipedia.org/") or not isinstance(e["revision_id"], int):
                problems.append(f"{show} E{e['overall_episode']}: not from a pinned Wikipedia revision")
    return by_show


def check_catalog(by_show, problems):
    shows = read_json(CATALOG)["shows"]
    if set(shows) != set(by_show):
        problems.append(f"catalog shows {sorted(shows)} differ from clean shows {sorted(by_show)}")
    for show, entry in shows.items():
        clean = {e["overall_episode"]: e["summary"] for e in by_show.get(show, [])}
        for e in entry["episodes"]:
            if set(e.get("texts", {})) != {"wikipedia"}:
                problems.append(f"catalog {show} E{e['number']}: text sources {sorted(e.get('texts', {}))}")
            elif clean.get(e["number"]) != e["texts"]["wikipedia"]:
                problems.append(f"catalog {show} E{e['number']}: differs from data/clean")
    return shows


def check_passages(passages, catalog, cfg, problems):
    last = {show: entry["episodes"][-1]["number"] for show, entry in catalog.items()}
    ids = Counter(p["passage_id"] for p in passages)
    problems += [f"duplicate passage_id {i}" for i, k in ids.items() if k > 1]
    keys = Counter(duplicate_key(p["text"]) for p in passages)
    repeated = [k for k, n in keys.items() if n > 1]
    if repeated:
        problems.append(f"{len(repeated)} duplicate passage texts, e.g. {repeated[0][:60]!r}")
    for p in passages:
        where = f"passage {p['passage_id']}"
        if p["label"] not in (0, 1):
            problems.append(f"{where}: label {p['label']!r}")
        if p["show"] == "friends" or cfg["shows"].get(p["show"], {}).get("role") != "train":
            problems.append(f"{where}: show {p['show']} is not a training show")
        elif p["show"] not in last or not 1 <= p["overall_episode"] < last[p["show"]]:
            problems.append(f"{where}: episode {p['overall_episode']} outside 1..{last.get(p['show'], 0) - 1}")
        if HANDLE.search(p["text"]):
            problems.append(f"{where}: contains a Reddit handle")


def check_comments(problems):
    for row in read_jsonl(CLEAN / "comments.jsonl"):
        if "author" in row:
            problems.append("clean comments still have usernames")
            break
        if HANDLE.search(row["text"]):
            problems.append(f"comment {row['comment_id']}: contains a Reddit handle")
            break
    for row in read_jsonl(CLEAN / "comments.jsonl"):
        if row["show"] == "friends":
            problems.append("Friends comments in the training comment table")
            break


def manifest(passages, episodes, cfg):
    rows = defaultdict(lambda: {"episodes": 0, "passages": 0, "tagged": 0})
    for e in episodes:
        rows[e["show"]]["episodes"] += 1
    for p in passages:
        rows[p["show"]]["passages"] += 1
        rows[p["show"]]["tagged"] += p["label"]
    files = [DATASET / n for n in ("passages.jsonl", "episodes.jsonl", "friends_test.jsonl", "stats.json")]
    files += [CATALOG, CLEAN / "episodes.jsonl", CLEAN / "threads.jsonl", CLEAN / "report.json"]
    return {"created_at": now(), "config_sha256": sha256(rel_path("config/shows.json")),
            "rows_per_show": dict(rows), "report": read_json(CLEAN / "report.json"),
            "files": {rel(f): sha256(f) for f in files}, "sources": read_json(CLEAN / "sources.json")}


def rel_path(p):
    from common import ROOT
    return ROOT / p


def main():
    cfg, problems = config(), []
    episodes = read_jsonl(DATASET / "episodes.jsonl")
    passages = read_jsonl(DATASET / "passages.jsonl")
    by_show = check_episodes(episodes, cfg, problems)
    catalog = check_catalog(by_show, problems)
    check_passages(passages, catalog, cfg, problems)
    check_comments(problems)
    friends = read_jsonl(DATASET / "friends_test.jsonl")
    if len(friends) != 312:
        problems.append(f"Friends test set has {len(friends)} comments, expected 312")
    if problems:
        print(f"VALIDATION FAILED ({len(problems)} problems):")
        for p in problems[:200]:
            print("  -", p)
        sys.exit(1)
    write_json(DATASET / "MANIFEST.json", manifest(passages, episodes, cfg))
    print(f"Validation passed: {len(episodes)} episodes, {len(passages)} passages, {len(friends)} Friends test comments. "
          "Wrote data/dataset/MANIFEST.json")


if __name__ == "__main__":
    main()
