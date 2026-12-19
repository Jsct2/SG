"""Build shareable v4 inputs from local caches. Never copy author metadata or full threads."""
import csv
import hashlib
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
OUT = DATA / "v4"
MENTION = re.compile(r"(?<!\w)(/?u/)([\w-]+)", re.I)


def reddit_rows():
    # Keep token boundaries, but avoid a common placeholder becoming a learned feature.
    def replace_handle(match):
        nonlocal counter
        counter += 1
        parts = match[2].split("-")
        return match[1] + "-".join(f"anon{counter}part{i}" for i in range(len(parts)))

    counter = 0
    with (DATA / "reddit/units.jsonl").open(encoding="utf-8") as source:
        for line in source:
            row = json.loads(line)
            yield {"show": row["show"], "episode": row["episode"],
                   "text": MENTION.sub(replace_handle, row["text"]), "label": row["label"]}


def friends():
    selected, threads = {}, {}
    with (ROOT / "research/transfer/friends.csv").open(encoding="utf-8") as labels:
        for row in csv.DictReader(labels):
            thread, key = row["thread"], row["id"]
            if thread not in threads:
                path = DATA / "friends" / f"{thread}.json"
                threads[thread] = json.loads(path.read_text(encoding="utf-8"))
            text = threads[thread][key]
            if hashlib.sha256(text.encode()).hexdigest() != row["sha256"] or MENTION.search(text):
                raise ValueError(f"Review changed or identifying comment {key}")
            selected.setdefault(thread, {})[key] = text
    return selected


def main():
    rows, sample = list(reddit_rows()), friends()
    n = sum(map(len, sample.values()))
    if len(rows) != 6696 or n != 312:
        raise ValueError(f"Unexpected sample sizes ({len(rows)}, {n}). Review the crawl before publishing.")
    OUT.mkdir(exist_ok=True)
    with (OUT / "reddit.jsonl").open("w", encoding="utf-8") as stream:
        for row in rows:
            stream.write(json.dumps(row, ensure_ascii=False) + "\n")
    (OUT / "friends.json").write_text(json.dumps(sample, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Saved {len(rows)} candidate training passages and {n} labeled Friends comments.")


if __name__ == "__main__":
    main()
