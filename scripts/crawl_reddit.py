"""Crawl Reddit episode-discussion threads for the catalog's shows from public archives.

    python scripts/crawl_reddit.py              # discover threads, map them to episodes, download comments
    python scripts/crawl_reddit.py --limit 1000 # comments per thread (default 1000)

Thread search uses PullPush; comment trees come from Arctic Shift (scripts/arctic_shift.py). Both archive
public Reddit data; requests are paced and retried. Output goes to data/reddit/ (not in git, because it is
Reddit users' text). The list of threads and their episode numbers is also written to research/real/threads.json.
Re-running resumes: threads already downloaded are skipped.
"""
import argparse, datetime as dt, json, re
from pathlib import Path
from arctic_shift import comment_tree, pullpush_posts

REPO = Path(__file__).resolve().parents[1]
OUT = REPO / "data" / "reddit"
CATALOG = REPO / "extension" / "episode_catalog.json"
MIN_COMMENTS = 30

# show -> (subreddit, title search word, author or None, first day, last day)
SEARCHES = {
    "attack_on_titan": ("anime", "Shingeki", "AutoLovepon", "2017-03-25", "2023-12-01"),
    "demon_slayer_kimetsu_no_yaiba": ("anime", "Kimetsu", "AutoLovepon", "2019-04-01", "2022-03-01"),
    "spy_x_family": ("anime", "Family", "AutoLovepon", "2022-04-01", "2023-12-31"),
    "kaguya_sama_love_is_war": ("anime", "Kaguya", "AutoLovepon", "2019-01-05", "2022-07-01"),
    "mob_psycho_100": ("anime", "Psycho", "AutoLovepon", "2016-07-01", "2022-12-31"),
    "dr_stone": ("anime", "Stone", "AutoLovepon", "2019-07-01", "2023-12-31"),
    "my_hero_academia": ("anime", "Academia", "AutoLovepon", "2017-03-25", "2024-10-31"),
    "better_call_saul": ("betterCallSaul", "Discussion", None, "2015-02-01", "2022-08-31"),
    "stranger_things": ("StrangerThings", "Discussion", None, "2016-07-01", "2022-08-01"),
    "arcane": ("arcane", "Discussion", None, "2021-11-01", "2021-12-31"),
}


def overall_episode(show, title, seasons):
    """Overall episode number for a thread title, or None when the title is not an episode thread of this show."""
    t = title.replace("[Spoilers] ", "")
    m = re.search(r"Episode (\d+)", t)
    n = int(m.group(1)) if m else None
    start = lambda s: sum(seasons[: s - 1])          # episodes before season s
    if show == "attack_on_titan" and n and "Shingeki" in t:
        if "Final Season Part 2" in t: return n if n >= 76 else 75 + n
        return n                                       # r/anime numbers AoT episodes overall from season 3 on
    if show == "demon_slayer_kimetsu_no_yaiba" and n and t.startswith("Kimetsu no Yaiba"):
        if "Movie" in t: return None
        return n + (33 if "Yuukaku" in t else 26 if "Mugen" in t else 0)
    if show == "spy_x_family" and n and re.match(r"spy x family", t, re.I):
        return n + 25 if "Season 2" in t else n       # Part 2 titles already use overall numbers
    if show == "kaguya_sama_love_is_war" and n and t.startswith("Kaguya-sama wa Kokurasetai"):
        return n + (24 if "Ultra Romantic" in t else 12 if "Kokurasetai?" in t else 0)
    if show == "mob_psycho_100" and n and t.startswith("Mob Psycho 100 Season"):
        s = int(re.search(r"Season (\d+)", t).group(1)); return n + {2: 12, 3: 25}.get(s, 0)
    if show == "dr_stone" and n and t.startswith("Dr. Stone"):
        return n + (35 if "New World" in t else 24 if "Stone Wars" in t else 0)
    if show == "my_hero_academia" and n and "Boku no Hero Academia" in t and "Memories" not in t:
        s = re.search(r"Season (\d+)", t)
        s = int(s.group(1)) if s else None
        if s == 3: return n if n >= 39 else 38 + n
        if s == 6: return n if n >= 100 else 113 + n
        if s in (4, 5, 7): return n + {4: 63, 5: 88, 7: 138}[s]
        return n if n > 13 else None
    if show in ("better_call_saul", "stranger_things"):
        m = re.search(r"S0?(\d+)\s*E0?(\d+)", t)
        if not m: return None
        if show == "better_call_saul" and "Post-Episode" not in t: return None
        return start(int(m.group(1))) + int(m.group(2))
    if show == "arcane":
        m = re.search(r"Act (\d), Ep (\d)", t)
        if not m: return None
        act, ep = map(int, m.groups()); return ep if ep > 3 or act == 1 else (act - 1) * 3 + ep
    return None


def discover(catalog):
    path = OUT / "threads_discovered.json"
    found = json.loads(path.read_text()) if path.exists() else {}
    ts = lambda d: int(dt.datetime(*map(int, d.split("-")), tzinfo=dt.timezone.utc).timestamp())
    for show, (sub, word, author, first, last) in SEARCHES.items():
        if show in found: continue
        rows = pullpush_posts(sub, word, ts(first), ts(last), author)
        found[show] = [dict(r, subreddit=sub) for r in rows if "discussion" in (r.get("title") or "").lower()]
        path.write_text(json.dumps(found, indent=1))
        print(f"  discovered {show}: {len(found[show])} threads", flush=True)
    threads = {}
    for show, rows in found.items():
        seasons = catalog["shows"][show]["seasons"]
        last_episode = catalog["shows"][show]["episodes"][-1]["number"]
        best = {}
        for r in rows:
            e = overall_episode(show, r["title"], seasons)
            if not e or e > last_episode or (r.get("num_comments") or 0) < MIN_COMMENTS: continue
            if e not in best or r["num_comments"] > best[e]["num_comments"]:
                best[e] = {"id": r["id"], "title": r["title"], "episode": e, "num_comments": r["num_comments"], "subreddit": r["subreddit"]}
        threads[show] = [best[e] for e in sorted(best)]
    return threads


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=1000, help="comments per thread")
    args = ap.parse_args()
    OUT.mkdir(parents=True, exist_ok=True); (OUT / "comments").mkdir(exist_ok=True)
    catalog = json.loads(CATALOG.read_text(encoding="utf-8"))
    threads = discover(catalog)
    (OUT / "threads.json").write_text(json.dumps(threads, indent=1))
    (REPO / "research" / "real").mkdir(parents=True, exist_ok=True)
    (REPO / "research" / "real" / "threads.json").write_text(json.dumps(threads, indent=1))
    for show, items in threads.items():
        # Resume per thread: threads already in the file are skipped, new ones (e.g. after the catalog grew) are added.
        target = OUT / "comments" / f"{show}.jsonl"
        done = {json.loads(l)["link_id"] for l in target.open(encoding="utf-8")} if target.exists() else set()
        todo = [t for t in items if "t3_" + t["id"] not in done]
        with target.open("a", encoding="utf-8") as f:
            for t in todo:
                try:
                    comments = comment_tree(t["id"], limit=args.limit)
                except RuntimeError as error:          # still failing after retries: skip, a later run retries it
                    print(f"  {show} E{t['episode']}: skipped ({error})", flush=True)
                    continue
                for c in comments:
                    f.write(json.dumps({k: c.get(k) for k in ("id", "link_id", "parent_id", "author", "body", "score", "created_utc")}, ensure_ascii=False) + "\n")
                f.flush()
                print(f"  {show} E{t['episode']}: done", flush=True)
        print(f"{show}: {len(items)} threads ({len(todo)} new)", flush=True)

if __name__ == "__main__":
    main()
