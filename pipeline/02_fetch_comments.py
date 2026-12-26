"""Step 2: Reddit episode threads and comment trees from Arctic Shift.

    python pipeline/02_fetch_comments.py                    # search, verify, download missing threads
    python pipeline/02_fetch_comments.py --offline          # check cache/raw/reddit only
    python pipeline/02_fetch_comments.py --seed data        # copy the v4 crawl into cache/raw/reddit, unchanged

Raw layout (git-ignored, never committed):
  cache/raw/reddit/search/<show>.json        Arctic Shift thread search results
  cache/raw/reddit/comments/<show>.jsonl     comment trees, one comment per line, appended per thread
  cache/raw/reddit/friends/<thread>.json     the four Friends test threads
  cache/raw/reddit/SEEDED.json               provenance of files copied from the v4 crawl (--seed)

Seeding copies files byte for byte. The v4 thread search came from PullPush and is kept as
search_pullpush_v4.json; step 3 uses it only for shows with no Arctic Shift search yet, and says so.
Threads are downloaded only if their comments are not in the raw file yet, so reruns resume.
"""
import argparse
import datetime as dt
import json
import shutil
import sys
from pathlib import Path

from arctic_shift import Unavailable, comment_tree, search_posts
from common import RAW, ROOT, config, now, read_json, rel, sha256, write_json
from reddit_rules import select_threads

REDDIT = RAW / "reddit"
FIELDS = ("id", "link_id", "parent_id", "author", "body", "score", "created_utc")


def seed(source):
    """Copy the v4 crawl (data/reddit, data/friends at tag v4-final) into cache/raw/reddit without changing a byte."""
    source = Path(source).resolve()
    copies = [(source / "reddit" / "threads_discovered.json", REDDIT / "search_pullpush_v4.json")]
    copies += [(p, REDDIT / "comments" / p.name) for p in sorted((source / "reddit" / "comments").glob("*.jsonl"))]
    for thread in config()["shows"]["friends"]["test_threads"]:
        copies.append((source / "friends" / f"{thread}.json", REDDIT / "friends" / f"{thread}.json"))
    record = read_json(REDDIT / "SEEDED.json") if (REDDIT / "SEEDED.json").exists() else {"files": {}}
    for src, dst in copies:
        if not src.exists():
            sys.exit(f"Seed file missing: {src}")
        if dst.exists():
            if sha256(dst) != sha256(src):
                sys.exit(f"{rel(dst)} exists and differs from {src}; not overwriting raw data")
            continue
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dst)
        record["files"][rel(dst)] = {
            "copied_from": rel(src), "sha256": sha256(dst), "copied_at": now(),
            "source_modified": dt.datetime.fromtimestamp(src.stat().st_mtime, dt.timezone.utc).replace(microsecond=0).isoformat(),
            "origin": "PullPush thread search (v4 crawl)" if "pullpush" in dst.name
                      else "Arctic Shift comments/tree (v4 crawl, fields: " + ", ".join(FIELDS) + ")"
                      if dst.suffix == ".jsonl" else "Arctic Shift comments/tree (v4 fetch_friends.py, id -> body only)"}
    write_json(REDDIT / "SEEDED.json", record)
    print(f"Seeded {len(record['files'])} raw files from {source}")


def downloaded_threads(show):
    path = REDDIT / "comments" / f"{show}.jsonl"
    if not path.exists():
        return set()
    with path.open(encoding="utf-8") as f:
        return {json.loads(line)["link_id"].removeprefix("t3_") for line in f if line.strip()}


def online():
    ts = lambda d: int(dt.datetime(*map(int, d.split("-")), tzinfo=dt.timezone.utc).timestamp())
    v4 = read_json(ROOT / "research" / "real" / "threads.json")
    report = {}
    for show, entry in config()["shows"].items():
        r = entry.get("reddit")
        if not r:
            continue
        path = REDDIT / "search" / f"{show}.json"
        if not path.exists():
            rows = search_posts(r["subreddit"], r["title_search"], ts(r["after"]), ts(r["before"]), r["author"])
            write_json(path, {"source": "Arctic Shift posts/search", "fetched_at": now(), "query": r, "rows": rows})
        rows = read_json(path)["rows"]
        found = {row["id"] for row in rows}
        missed = [t for t in v4.get(show, []) if t["id"] not in found]
        report[show] = {"search_rows": len(rows), "v4_threads": len(v4.get(show, [])),
                        "v4_threads_missed": [f"{t['id']} E{t['episode']}" for t in missed]}
        chosen = select_threads(rows, r["title_rule"], entry["seasons"], r["min_comments"])
        done = downloaded_threads(show)
        target = REDDIT / "comments" / f"{show}.jsonl"
        target.parent.mkdir(parents=True, exist_ok=True)
        for episode, row in sorted(chosen.items()):
            if row["id"] in done:
                continue
            comments = comment_tree(row["id"])
            with target.open("a", encoding="utf-8") as f:
                for c in comments:
                    f.write(json.dumps({k: c.get(k) for k in FIELDS}, ensure_ascii=False) + "\n")
            print(f"  {show} E{episode}: {len(comments)} comments", flush=True)
        print(f"{show}: {len(rows)} search rows, {len(missed)} of {len(v4.get(show, []))} v4 threads not found", flush=True)
    for thread in config()["shows"]["friends"]["test_threads"]:
        path = REDDIT / "friends" / f"{thread}.json"
        if not path.exists():
            comments = comment_tree(thread, limit=500)
            rows = {c["id"]: c["body"] for c in comments if c["body"] not in ("[deleted]", "[removed]")
                    and c.get("author") != "AutoModerator"}
            write_json(path, rows)
    write_json(REDDIT / "search_report.json", report)


def offline():
    problems = []
    for show, entry in config()["shows"].items():
        if entry.get("reddit") and not (REDDIT / "comments" / f"{show}.jsonl").exists():
            problems.append(f"no comments for {show}")
    for thread in config()["shows"]["friends"]["test_threads"]:
        if not (REDDIT / "friends" / f"{thread}.json").exists():
            problems.append(f"no Friends thread {thread}")
    if not any((REDDIT / "search").glob("*.json")) and not (REDDIT / "search_pullpush_v4.json").exists():
        problems.append("no thread search results")
    if problems:
        sys.exit("Offline, and cache/raw/reddit is incomplete:\n  " + "\n  ".join(problems))
    print("Reddit: using cache/raw/reddit as is")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--offline", action="store_true")
    ap.add_argument("--seed", metavar="DIR", help="copy the v4 crawl from DIR (normally data) into cache/raw/reddit")
    args = ap.parse_args()
    if args.seed:
        seed(args.seed)
    if args.offline:
        offline()
        return
    try:
        online()
    except Unavailable as error:
        sys.exit(f"Arctic Shift is unavailable ({error}). Nothing was changed; rerun later or use --offline.")


if __name__ == "__main__":
    main()
