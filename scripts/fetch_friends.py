"""Fetch the four public r/howyoudoin threads in the independent Friends case study.

Keep text and IDs locally, without usernames or votes. Never add these to training.
"""
import json
from pathlib import Path

from arctic_shift import comment_tree

OUT = Path(__file__).resolve().parents[1] / "data" / "friends"
THREADS = ("1ec0mbi", "14gpgny", "1l8l3sp", "o5ibyt")


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for thread in THREADS:
        path = OUT / f"{thread}.json"
        if path.exists():
            continue
        comments = comment_tree(thread, limit=500)
        rows = {c["id"]: c["body"] for c in comments
                if c["body"] not in ("[deleted]", "[removed]") and c.get("author") != "AutoModerator"}
        if not rows:
            raise ValueError(f"No comments returned for {thread}")
        path.write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding="utf-8")
        print(thread, len(rows), flush=True)


if __name__ == "__main__":
    main()
