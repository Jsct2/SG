"""Step 3: turn cache/raw into tidy tables in cache/clean. Reads cache/raw and config only.

    python pipeline/03_clean.py

Outputs
  episodes.jsonl          show, season, episode, overall_episode, title, summary, source_url, revision_id
  threads.jsonl           thread_id, show, overall_episode, title, num_comments
  comments.jsonl          comment_id, show, overall_episode, thread_id, text      (git-ignored: Reddit text)
  friends_comments.jsonl  comment_id, thread_id, text                             (test only)
  report.json             included and excluded shows with reasons, threads without downloaded comments
  sources.json            every raw file used: origin, revision, fetch date, SHA-256

A show is included only if its Wikipedia summaries cover every episode from 1 to its last summary.
Bot and deleted comments are dropped, then usernames are dropped and u/ mentions replaced.
"""
import sys
from collections import defaultdict

import wiki_parser
from common import CLEAN, RAW, config, read_json, read_jsonl, rel, season_episode, sha256, write_json, write_jsonl
from reddit_rules import BOTS, REMOVED, anonymize, select_threads

REDDIT = RAW / "reddit"


def episodes_of(show, entry, sources, ignored):
    """{overall number: row} from the show's pinned pages, in config order."""
    rows = {}
    for page in entry["wikipedia"]:
        path = RAW / "wikipedia" / show / f"{page['revision']}.json"
        if not path.exists():
            sys.exit(f"Missing {rel(path)}: run pipeline/01_fetch_summaries.py")
        raw = read_json(path)
        sources.append({"file": rel(path), "origin": "English Wikipedia (MediaWiki API action=parse)",
                        "title": raw["title"], "revision": raw["revision"], "fetched_at": raw["fetched_at"],
                        "sha256": sha256(path)})
        skip = set(entry.get("skip_rows", {}).get(str(page["revision"]), []))
        skipped = []
        parsed = wiki_parser.episodes(raw["html"], entry.get("two_part_split"), skip, skipped)
        ignored += [f"{raw['title']}: {cell} {title!r}" for cell, title in skipped]
        for number, title, summary in parsed:
            if number in rows:
                sys.exit(f"{show}: episode {number} appears twice ({raw['title']}). "
                         "Add it to skip_rows in config/shows.json only after checking the page.")
            rows[number] = {"title": title, "summary": summary, "source_url": raw["url"], "revision_id": raw["revision"]}
    return rows


def clean_episodes(cfg, sources, report):
    out, last = [], {}
    for show, entry in cfg["shows"].items():
        ignored = []
        rows = episodes_of(show, entry, sources, ignored)
        if ignored:
            report["ignored_rows"][show] = ignored
        with_text = sorted(n for n, r in rows.items() if r["summary"])
        expected = sum(entry["seasons"])
        gaps = [n for n in range(1, (with_text[-1] if with_text else 0) + 1) if n not in set(with_text)]
        if not with_text or gaps:
            reason = "no Wikipedia summaries" if not with_text else f"episodes without a summary: {gaps}"
            report["excluded"][show] = {"role": entry["role"], "reason": reason, "expected": expected,
                                        "with_summary": len(with_text)}
            continue
        last[show] = with_text[-1]
        report["included"][show] = {"role": entry["role"], "expected": expected, "episodes": len(with_text),
                                    "complete": len(with_text) == expected}
        for n in with_text:
            season, episode = season_episode(n, entry["seasons"])
            r = rows[n]
            out.append({"show": show, "season": season, "episode": episode, "overall_episode": n, "title": r["title"],
                        "summary": r["summary"], "source_url": r["source_url"], "revision_id": r["revision_id"]})
    return out, last


def thread_search(show, sources):
    path = REDDIT / "search" / f"{show}.json"
    if path.exists():
        sources.append({"file": rel(path), "origin": "Arctic Shift posts/search", "sha256": sha256(path)})
        return read_json(path)["rows"], "Arctic Shift"
    seeded = REDDIT / "search_pullpush_v4.json"
    data = read_json(seeded)
    if show not in data:
        sys.exit(f"No thread search for {show}")
    return [dict(r) for r in data[show]], "PullPush (v4 crawl)"


def clean_reddit(cfg, last, sources, report):
    threads, comments = [], []
    for show, entry in cfg["shows"].items():
        r = entry.get("reddit")
        if not r or show not in last:
            continue
        rows, origin = thread_search(show, sources)
        chosen = {e: row for e, row in select_threads(rows, r["title_rule"], entry["seasons"], r["min_comments"]).items()
                  if e <= last[show]}
        path = REDDIT / "comments" / f"{show}.jsonl"
        sources.append({"file": rel(path), "origin": "Arctic Shift comments/tree", "sha256": sha256(path)})
        by_thread = defaultdict(list)
        for c in read_jsonl(path):  # file order, as v4 read it
            by_thread[(c.get("link_id") or "").removeprefix("t3_")].append(c)
        episode_of = {row["id"]: e for e, row in chosen.items()}
        missing = [f"{row['id']} E{e}" for e, row in sorted(chosen.items()) if row["id"] not in by_thread]
        report["threads"][show] = {"search": origin, "selected": len(chosen), "without_comments": missing}
        for e, row in sorted(chosen.items()):
            if row["id"] in by_thread:
                threads.append({"thread_id": row["id"], "show": show, "overall_episode": e,
                                "title": row["title"], "num_comments": row["num_comments"]})
        for c in read_jsonl(path):
            thread = (c.get("link_id") or "").removeprefix("t3_")
            body = c.get("body") or ""
            if thread not in episode_of or c.get("author") in BOTS or body in REMOVED:
                continue
            comments.append({"comment_id": c["id"], "show": show, "overall_episode": episode_of[thread],
                             "thread_id": thread, "text": anonymize(body)})
    return threads, comments


def clean_friends(cfg, sources):
    out = []
    for thread in cfg["shows"]["friends"]["test_threads"]:
        path = REDDIT / "friends" / f"{thread}.json"
        sources.append({"file": rel(path), "origin": "Arctic Shift comments/tree (Friends test threads)",
                        "sha256": sha256(path)})
        for comment_id, body in read_json(path).items():
            out.append({"comment_id": comment_id, "thread_id": thread, "text": anonymize(body)})
    return out


def main():
    cfg, sources = config(), []
    report = {"included": {}, "excluded": {}, "ignored_rows": {}, "threads": {}}
    episodes, last = clean_episodes(cfg, sources, report)
    threads, comments = clean_reddit(cfg, last, sources, report)
    friends = clean_friends(cfg, sources)
    seeded = REDDIT / "SEEDED.json"
    if seeded.exists():
        record = read_json(seeded)["files"]
        for s in sources:
            if s["file"] in record:
                s.update(seeded_from=record[s["file"]]["copied_from"], origin=record[s["file"]]["origin"],
                         fetched_at=record[s["file"]]["source_modified"])
    write_jsonl(CLEAN / "episodes.jsonl", episodes)
    write_jsonl(CLEAN / "threads.jsonl", threads)
    write_jsonl(CLEAN / "comments.jsonl", comments)
    write_jsonl(CLEAN / "friends_comments.jsonl", friends)
    write_json(CLEAN / "report.json", report)
    write_json(CLEAN / "sources.json", sources)
    for show, why in report["excluded"].items():
        print(f"  excluded {show} ({why['role']}): {why['reason']}")
    for show, t in report["threads"].items():
        if t["without_comments"]:
            print(f"  {show}: {len(t['without_comments'])} selected threads have no downloaded comments")
    print(f"Clean: {len(episodes)} episodes in {len(last)} shows, {len(threads)} threads, {len(comments)} comments, "
          f"{len(friends)} Friends test comments")


if __name__ == "__main__":
    main()
