"""Step 5: check data/shows and the catalog, then write data/MANIFEST.json.

    python pipeline/05_validate.py

Fails (exit 1, listing every problem) on: gaps or duplicate episode numbers, very short summaries, unpinned
revisions, a catalog that differs from the summaries, documents in no class or two, duplicate documents
(within or across shows), documents outside the show's episode range, leftover u/ handles or usernames,
a dictionary that does not match its documents' terms, Friends training data or dictionary, or a test set
that is not the 312 labelled comments. The MANIFEST is written only when every check passes.
"""
import hashlib
import re
import sys
from collections import Counter

from common import CATALOG, CLEAN, CONFIG, DATA, config, now, read_json, read_jsonl, rel, sha256, write_json
from reddit_rules import duplicate_key

SHOWS = DATA / "shows"
HANDLE = re.compile(r"(?<!\w)/?u/(?!anon[0-9a-f]{8}\b)[\w-]+", re.I)


def table(path):
    lines = path.read_text(encoding="utf-8").splitlines()
    header = lines[0].split("\t")
    return [dict(zip(header, line.split("\t"))) for line in lines[1:]]


def classes(path):
    return {line.split()[0]: [int(i) for i in line.split()[1:]]
            for line in path.read_text(encoding="utf-8").splitlines() if line.strip()}


def numbered(folder):
    return sorted(int(p.stem) for p in folder.glob("*.txt"))


def check_summaries(cfg, show, problems):
    folder = SHOWS / show
    rows = table(folder / "summaries.txt")
    revisions = {p["revision"] for p in cfg["shows"][show]["wikipedia"]}
    minimum = cfg.get("summary_min_words", 30)
    eps = {}
    for r in rows:
        n = int(r["episode"])
        if n in eps:
            problems.append(f"{show}: episode {n} listed twice")
        eps[n] = (folder / "summaries" / f"{n}.txt").read_text(encoding="utf-8")
        if len(eps[n].split()) < minimum:
            problems.append(f"{show} E{n}: summary has {len(eps[n].split())} words (minimum {minimum})")
        if int(r["revision_id"]) not in revisions:
            problems.append(f"{show} E{n}: revision {r['revision_id']} is not a pinned Wikipedia revision")
    if not eps:
        problems.append(f"{show}: no summaries")
        return eps
    gaps = sorted(set(range(1, max(eps) + 1)) - set(eps))
    if gaps:
        problems.append(f"{show}: missing episodes {gaps}")
    if numbered(folder / "summaries") != sorted(eps):
        problems.append(f"{show}: summary files do not match summaries.txt")
    return eps


def check_training(show, last, seen, problems):
    folder = SHOWS / show
    index = table(folder / "training_index.txt")
    ids = [int(r["doc_id"]) for r in index]
    if ids != list(range(1, len(ids) + 1)) or numbered(folder / "training_dataset") != ids:
        problems.append(f"{show}: training_index.txt and training_dataset/ do not list the same IDs 1..N")
    cls = classes(folder / "training.txt")
    if set(cls) != {"0", "1"}:
        problems.append(f"{show}: training.txt classes {sorted(cls)}, expected 1 and 0")
    member = Counter(i for v in cls.values() for i in v)
    if set(member) != set(ids) or any(k != 1 for k in member.values()):
        problems.append(f"{show}: every document must be in exactly one class of training.txt")
    texts = []
    for r in index:
        i, episode = int(r["doc_id"]), int(r["episode"])
        text = (folder / "training_dataset" / f"{i}.txt").read_text(encoding="utf-8")
        texts.append(text)
        if not 1 <= episode < last:
            problems.append(f"{show} doc {i}: episode {episode} outside 1..{last - 1}")
        if HANDLE.search(text):
            problems.append(f"{show} doc {i}: contains a Reddit handle")
        seen[duplicate_key(text)] += 1
    terms = table(folder / "dictionary.txt")
    if [int(r["t_index"]) for r in terms] != list(range(1, len(terms) + 1)):
        problems.append(f"{show}: dictionary.txt t_index is not 1..V")
    if [r["term"] for r in terms] != sorted(r["term"] for r in terms):
        problems.append(f"{show}: dictionary.txt terms are not sorted")
    return {"documents": len(ids), "tagged": len(cls.get("1", [])), "safe": len(cls.get("0", [])),
            "dictionary_terms": len(terms)}


def check_test(cfg, problems):
    folder = SHOWS / "friends"
    if (folder / "dictionary.txt").exists() or (folder / "training_dataset").exists():
        problems.append("friends must have no training data or dictionary")
    index = table(folder / "testing_index.txt")
    kinds = classes(folder / "testing.txt")
    digests = {}
    for line in (CONFIG.parent.parent / cfg["shows"]["friends"]["test_labels"]).read_text().splitlines()[1:]:
        thread, cid, digest, kind = line.split(",")
        digests[(thread, cid)] = (digest, kind)
    kind_of = {i: k for k, ids in kinds.items() for i in ids}
    for r in index:
        i = int(r["doc_id"])
        body = (folder / "testing_dataset" / f"{i}.txt").read_bytes()
        digest, kind = digests.get((r["thread"], r["comment_id"]), (None, None))
        if hashlib.sha256(body).hexdigest() != digest or kind_of.get(i) != kind:
            problems.append(f"friends test doc {i}: text or label differs from the labelled snapshot")
    if len(index) != 312 or len(kind_of) != 312 or numbered(folder / "testing_dataset") != list(range(1, 313)):
        problems.append(f"Friends test set has {len(index)} documents, expected 312")
    return {k: len(v) for k, v in kinds.items()}


def check_catalog(summaries, problems):
    shows = read_json(CATALOG)["shows"]
    if set(shows) != set(summaries):
        problems.append(f"catalog shows {sorted(shows)} differ from data/shows {sorted(summaries)}")
    for show, entry in shows.items():
        for e in entry["episodes"]:
            if set(e.get("texts", {})) != {"wikipedia"}:
                problems.append(f"catalog {show} E{e['number']}: text sources {sorted(e.get('texts', {}))}")
            elif summaries.get(show, {}).get(e["number"]) != e["texts"]["wikipedia"]:
                problems.append(f"catalog {show} E{e['number']}: differs from data/shows/{show}/summaries")


def sha256_folder(folder):
    """One hash over every file's relative path and content, in sorted order."""
    h = hashlib.sha256()
    for p in sorted(folder.rglob("*")):
        if p.is_file():
            h.update(p.relative_to(folder).as_posix().encode() + b"\0" + p.read_bytes())
    return h.hexdigest()


def main():
    cfg, problems = config(), []
    if sorted(p.name for p in SHOWS.iterdir()) != sorted(cfg["shows"]):
        problems.append(f"data/shows has {sorted(p.name for p in SHOWS.iterdir())}, config has {sorted(cfg['shows'])}")
    summaries, shows, seen, test = {}, {}, Counter(), {}
    for show, entry in cfg["shows"].items():
        summaries[show] = check_summaries(cfg, show, problems)
        shows[show] = {"role": entry["role"], "episodes": len(summaries[show])}
        if entry["role"] == "train":
            shows[show].update(check_training(show, max(summaries[show], default=0), seen, problems))
        elif entry["role"] == "test":
            test = check_test(cfg, problems)
            shows[show]["test"] = test
    repeated = [k for k, n in seen.items() if n > 1]
    if repeated:
        problems.append(f"{len(repeated)} duplicate training documents, e.g. {repeated[0][:60]!r}")
    check_catalog(summaries, problems)
    for row in read_jsonl(CLEAN / "comments.jsonl"):
        if "author" in row or row["show"] == "friends":
            problems.append("clean comments keep usernames or include Friends")
            break
    if problems:
        print(f"VALIDATION FAILED ({len(problems)} problems):")
        for p in problems[:200]:
            print("  -", p)
        sys.exit(1)
    write_json(DATA / "MANIFEST.json", {
        "created_at": now(), "config_sha256": sha256(CONFIG), "shows": shows,
        "report": read_json(CLEAN / "report.json"), "stats": read_json(CLEAN / "stats.json"),
        "hashes": {**{rel(SHOWS / s): sha256_folder(SHOWS / s) for s in cfg["shows"]}, rel(CATALOG): sha256(CATALOG)},
        "sources": read_json(CLEAN / "sources.json")})
    n = sum(s.get("documents", 0) for s in shows.values())
    print(f"Validation passed: {n} training documents in {sum(s['role'] == 'train' for s in shows.values())} shows, "
          f"{sum(map(len, summaries.values()))} summaries, {sum(test.values())} test documents. Wrote data/MANIFEST.json")


if __name__ == "__main__":
    main()
