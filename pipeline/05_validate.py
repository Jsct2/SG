"""Step 5: check data/ and the catalog, then write data/MANIFEST.json.

    python pipeline/05_validate.py

Fails (exit 1, listing every problem) on: gaps or duplicate episode numbers, empty or very short summaries,
non-Wikipedia episode text, duplicate documents, classes other than 0/1 or documents in no class or two,
documents outside the catalog range, Friends in the training data, leftover usernames or u/ handles,
a dictionary that is not the model's vocabulary, or a catalog that differs from data/summaries.
The MANIFEST is written only when every check passes.
"""
import re
import sys
from collections import Counter, defaultdict

from common import CATALOG, CLEAN, CONFIG, DATA, config, now, read_json, read_jsonl, rel, sha256, write_json
from reddit_rules import duplicate_key

HANDLE = re.compile(r"(?<!\w)/?u/(?!anon[0-9a-f]{8}\b)[\w-]+", re.I)


def table(path):
    lines = path.read_text(encoding="utf-8").splitlines()
    header = lines[0].split("\t")
    return [dict(zip(header, line.split("\t"))) for line in lines[1:]]


def classes(path):
    return {line.split()[0]: [int(i) for i in line.split()[1:]]
            for line in path.read_text(encoding="utf-8").splitlines() if line.strip()}


def check_summaries(cfg, problems):
    rows = table(DATA / "summaries.txt")
    by_show = defaultdict(dict)
    revisions = {p["revision"] for e in cfg["shows"].values() for p in e["wikipedia"]}
    minimum = cfg.get("summary_min_words", 30)
    for r in rows:
        show, n = r["show"], int(r["episode"])
        if n in by_show[show]:
            problems.append(f"{show}: episode {n} listed twice")
        text = (DATA / "summaries" / show / f"{n}.txt").read_text(encoding="utf-8").strip()
        by_show[show][n] = text
        if len(text.split()) < minimum:
            problems.append(f"{show} E{n}: summary has {len(text.split())} words (minimum {minimum})")
        if int(r["revision_id"]) not in revisions:
            problems.append(f"{show} E{n}: revision {r['revision_id']} is not a pinned Wikipedia revision")
    for show, eps in by_show.items():
        gaps = sorted(set(range(1, max(eps) + 1)) - set(eps))
        if gaps:
            problems.append(f"{show}: missing episodes {gaps}")
        files = {int(p.stem) for p in (DATA / "summaries" / show).glob("*.txt")}
        if files != set(eps):
            problems.append(f"{show}: summary files do not match summaries.txt")
    return by_show


def check_catalog(by_show, problems):
    shows = read_json(CATALOG)["shows"]
    if set(shows) != set(by_show):
        problems.append(f"catalog shows {sorted(shows)} differ from data/summaries {sorted(by_show)}")
    for show, entry in shows.items():
        for e in entry["episodes"]:
            if set(e.get("texts", {})) != {"wikipedia"}:
                problems.append(f"catalog {show} E{e['number']}: text sources {sorted(e.get('texts', {}))}")
            elif by_show.get(show, {}).get(e["number"]) != e["texts"]["wikipedia"].strip():
                problems.append(f"catalog {show} E{e['number']}: differs from data/summaries")
    return {show: max(eps) for show, eps in by_show.items()}


def check_documents(cfg, last, problems):
    index = table(DATA / "documents.txt")
    ids = [int(r["doc_id"]) for r in index]
    files = sorted(int(p.stem) for p in (DATA / "documents").glob("*.txt"))
    if ids != list(range(1, len(ids) + 1)) or files != ids:
        problems.append("documents.txt and data/documents/ do not list the same IDs 1..N")
    cls = classes(DATA / "training.txt")
    if set(cls) != {"0", "1"}:
        problems.append(f"training.txt classes {sorted(cls)}, expected 0 and 1")
    member = Counter(i for v in cls.values() for i in v)
    if set(member) != set(ids) or any(k != 1 for k in member.values()):
        problems.append("every document must be in exactly one class of training.txt")
    texts = {}
    for r in index:
        i, show, episode = int(r["doc_id"]), r["show"], int(r["episode"])
        text = (DATA / "documents" / f"{i}.txt").read_text(encoding="utf-8").strip()
        texts[i] = text
        if show == "friends" or cfg["shows"].get(show, {}).get("role") != "train":
            problems.append(f"document {i}: {show} is not a training show")
        elif not 1 <= episode < last.get(show, 0):
            problems.append(f"document {i}: episode {episode} outside 1..{last.get(show, 0) - 1}")
        if HANDLE.search(text):
            problems.append(f"document {i}: contains a Reddit handle")
    repeated = [k for k, n in Counter(duplicate_key(t) for t in texts.values()).items() if n > 1]
    if repeated:
        problems.append(f"{len(repeated)} duplicate documents, e.g. {repeated[0][:60]!r}")
    return index, cls


def check_dictionary(problems):
    rows = table(DATA / "dictionary.txt")
    if [int(r["t_index"]) for r in rows] != list(range(1, len(rows) + 1)):
        problems.append("dictionary.txt t_index is not 1..V")
    if [r["term"] for r in rows] != sorted(r["term"] for r in rows):
        problems.append("dictionary.txt terms are not sorted")
    if any(int(r["df"]) < 5 for r in rows):
        problems.append("dictionary.txt has terms with df < 5")
    return len(rows)


def check_comments(problems):
    for row in read_jsonl(CLEAN / "comments.jsonl"):
        if "author" in row:
            problems.append("clean comments still have usernames")
            break
        if row["show"] == "friends":
            problems.append("Friends comments in the training comment table")
            break


def main():
    cfg, problems = config(), []
    by_show = check_summaries(cfg, problems)
    last = check_catalog(by_show, problems)
    index, cls = check_documents(cfg, last, problems)
    vocabulary = check_dictionary(problems)
    check_comments(problems)
    test = classes(DATA / "test.txt")
    n_test = sum(map(len, test.values()))
    if n_test != 312 or len(list((DATA / "test").glob("*.txt"))) != 312:
        problems.append(f"Friends test set has {n_test} documents, expected 312")
    if problems:
        print(f"VALIDATION FAILED ({len(problems)} problems):")
        for p in problems[:200]:
            print("  -", p)
        sys.exit(1)
    per_show = defaultdict(lambda: {"episodes": 0, "documents": 0, "tagged": 0})
    tagged = set(cls["1"])
    for show, eps in by_show.items():
        per_show[show]["episodes"] = len(eps)
    for r in index:
        per_show[r["show"]]["documents"] += 1
        per_show[r["show"]]["tagged"] += int(r["doc_id"]) in tagged
    files = [DATA / n for n in ("documents.txt", "training.txt", "dictionary.txt", "summaries.txt", "test.txt")]
    write_json(DATA / "MANIFEST.json", {
        "created_at": now(), "config_sha256": sha256(CONFIG), "rows_per_show": dict(per_show),
        "documents": len(index), "vocabulary": vocabulary, "test": {k: len(v) for k, v in test.items()},
        "report": read_json(CLEAN / "report.json"), "stats": read_json(CLEAN / "stats.json"),
        "files": {rel(f): sha256(f) for f in files + [CATALOG]},
        "folders": {rel(DATA / d): sha256_folder(DATA / d) for d in ("documents", "summaries", "test")},
        "sources": read_json(CLEAN / "sources.json")})
    print(f"Validation passed: {len(index)} documents, {vocabulary} terms, {sum(map(len, by_show.values()))} summaries, "
          f"{n_test} test documents. Wrote data/MANIFEST.json")


def sha256_folder(folder):
    """One hash over every file's relative path and content, in sorted order."""
    import hashlib
    h = hashlib.sha256()
    for p in sorted(folder.rglob("*.txt")):
        h.update(p.relative_to(folder).as_posix().encode() + b"\0" + p.read_bytes())
    return h.hexdigest()


if __name__ == "__main__":
    main()
