"""Turn crawled Reddit episode-discussion comments into a labeled spoiler dataset (distant supervision).

Input : data/reddit/threads.json, data/reddit/comments/<show>.jsonl   (scripts/crawl_reddit.py)
Output: data/reddit/units.jsonl     one passage per line (not in git: Reddit content)
        data/reddit/fan_text.json   per-episode untagged comment text, for fan-language episode models
        research/real/dataset.md    statistics (in git)

Labels come from the commenters themselves:
  * spoiler (1): text a commenter hid with Reddit spoiler markup, >!text!< or r/anime's older [label](/s "text").
    In the thread for episode E every reader has seen E, so hidden text is about later episodes or the source
    material: a spoiler for a viewer whose progress is E.
  * safe (0): a comment with no spoiler markup at all.

Each thread's comments are split in two by a hash of the comment id:
  * "model" half: untagged comments become fan-language text for episode E (fan_text.json).
  * "eval" half : untagged comments become safe test passages.
Spoiler passages are always test passages and never enter any episode model.
Safe passages are subsampled to match the length distribution of spoiler passages, so length alone cannot
separate the classes.
"""
import hashlib, html, json, random, re, sys
from collections import Counter, defaultdict
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
RAW = REPO / "data" / "reddit"
SEED = 41
MIN_WORDS, MAX_WORDS = 5, 60
SAFE_PER_SPOILER = 3
BOTS = {"AutoModerator", "AutoLovepon", "[deleted]", "Roboragi", "RemindMeBot", "B0tRank"}

NEW_STYLE = re.compile(r">!(.+?)!<", re.S)
OLD_STYLE = re.compile(r"\[([^\]]{0,60})\]\(\s*/s\s*\"(.+?)\"\s*\)", re.S)
LINK = re.compile(r"\[([^\]]*)\]\([^)]*\)")
URL = re.compile(r"https?://\S+")
QUOTE = re.compile(r"^\s*>(?!!).*$", re.M)


def clean(text):
    text = html.unescape(text)
    text = QUOTE.sub(" ", text)
    text = LINK.sub(r"\1", text)
    text = URL.sub(" ", text)
    text = re.sub(r"[*_~^#`]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def words(text): return len(re.findall(r"[\w']+", text))


def half(comment_id): return "model" if int(hashlib.md5(comment_id.encode()).hexdigest(), 16) % 2 == 0 else "eval"


def main():
    threads = json.loads((RAW / "threads.json").read_text(encoding="utf-8"))
    rng = random.Random(SEED)
    units, fan = [], defaultdict(lambda: defaultdict(list))
    stats = defaultdict(Counter)
    for show, items in threads.items():
        episode_of = {t["id"]: t["episode"] for t in items if t.get("episode")}
        path = RAW / "comments" / f"{show}.jsonl"
        if not path.exists() and "--partial" in sys.argv: path = path.with_suffix(".partial")   # quick checks mid-crawl
        if not path.exists(): continue
        spoilers, safe = [], []
        for line in path.open(encoding="utf-8"):
            try: c = json.loads(line)
            except json.JSONDecodeError: continue        # a line still being written by the crawler
            if not c.get("link_id"): continue
            episode = episode_of.get(c["link_id"].removeprefix("t3_"))
            body = c.get("body") or ""
            if not episode or c.get("author") in BOTS or body in ("[deleted]", "[removed]"): continue
            stats[show]["comments"] += 1
            hidden = [m.group(1) for m in NEW_STYLE.finditer(body)] + [m.group(2) for m in OLD_STYLE.finditer(body)]
            if hidden:
                stats[show]["comments with spoiler markup"] += 1
                for span in hidden:
                    text = clean(span)
                    if MIN_WORDS <= words(text) <= MAX_WORDS:
                        spoilers.append({"show": show, "episode": episode, "text": text, "label": 1, "id": c["id"]})
                continue
            text = clean(body)
            if words(text) < 3: continue
            if half(c["id"]) == "model":
                fan[show][episode].append(text)
            elif MIN_WORDS <= words(text) <= MAX_WORDS:
                safe.append({"show": show, "episode": episode, "text": text, "label": 0, "id": c["id"]})
        # Length-matched subsample of safe passages: same word-count bins as the spoiler passages.
        bins = lambda u: min(words(u["text"]) // 5, 11)
        want = Counter(bins(u) for u in spoilers)
        pool = defaultdict(list)
        for u in safe: pool[bins(u)].append(u)
        chosen = []
        for b, n in want.items():
            rng.shuffle(pool[b]); chosen += pool[b][: n * SAFE_PER_SPOILER]
        units += spoilers + chosen
        stats[show].update({"spoiler passages": len(spoilers), "safe passages (all)": len(safe), "safe passages (kept)": len(chosen),
                            "threads": len(episode_of), "fan-text comments": sum(len(v) for v in fan[show].values())})
    with (RAW / "units.jsonl").open("w", encoding="utf-8") as f:
        for u in units: f.write(json.dumps(u, ensure_ascii=False) + "\n")
    (RAW / "fan_text.json").write_text(json.dumps({s: {str(e): v for e, v in eps.items()} for s, eps in fan.items()}, ensure_ascii=False), encoding="utf-8")

    cols = ["threads", "comments", "comments with spoiler markup", "spoiler passages", "safe passages (all)", "safe passages (kept)", "fan-text comments"]
    lines = ["# Real Reddit spoiler dataset", "",
             "Built by `research/real/build_dataset.py` from episode-discussion threads crawled by `scripts/crawl_reddit.py`. "
             "Full threads stay in `data/reddit/`. See [thread IDs](threads.json) and the [curated v4 inputs](../../data/v4/README.md).", "",
             f"Passages are {MIN_WORDS}–{MAX_WORDS} words. Safe passages are length-matched to spoiler passages, {SAFE_PER_SPOILER} per spoiler.", "",
             "| Show | " + " | ".join(cols) + " |", "|---|" + "---:|" * len(cols)]
    for show in sorted(stats): lines.append(f"| {show} | " + " | ".join(f"{stats[show][c]:,}" for c in cols) + " |")
    total = Counter(); [total.update(v) for v in stats.values()]
    lines.append("| **total** | " + " | ".join(f"**{total[c]:,}**" for c in cols) + " |")
    (REPO / "research" / "real" / "dataset.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print("\n".join(lines))


if __name__ == "__main__":
    main()
