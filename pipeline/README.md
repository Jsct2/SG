# v5 data pipeline

One reproducible path from public sources to the experiment inputs and the extension catalog.

```sh
python3 pipeline/run.py              # fetch what is missing, then clean, build and validate
python3 pipeline/run.py --offline    # rebuild data/clean and data/dataset from data/raw only
python3 -m unittest discover -s tests/pipeline
```

| Step | Reads | Writes |
|---|---|---|
| `01_fetch_summaries.py` | `config/shows.json` | `data/raw/wikipedia/<show>/<revision>.json` |
| `02_fetch_comments.py` | `config/shows.json` | `data/raw/reddit/` (search results, comment trees, Friends test threads) |
| `03_clean.py` | `data/raw/`, config | `data/clean/` tidy tables, report, source list |
| `04_build_dataset.py` | `data/clean/`, config, `sources/aliases.json` | `data/dataset/`, `extension/episode_catalog.json` |
| `05_validate.py` | everything above | `data/dataset/MANIFEST.json` (only if every check passes) |

Each step runs alone, reuses cached downloads and never reads its own earlier output.

## Sources

1. **Episode summaries**: English Wikipedia episode tables, fetched with the MediaWiki API by the revision IDs
   pinned in `config/shows.json` (CC BY-SA 4.0). No other episode text enters the catalog.
2. **Reddit comments**: Arctic Shift thread search and comment trees (`pipeline/arctic_shift.py`).
3. **Nicknames**: `sources/aliases.json`.

`data/raw/` and the full comment tables in `data/clean/` stay local. They are Reddit users' text.

## Rules

- A show is included only if every episode from 1 to its last summary has a Wikipedia summary. Rows that
  are not episodes (recaps numbered like 13.5, PVs, OVA tables whose numbering restarts) are skipped and
  listed in `data/clean/report.json`.
- Labels are v4's: text hidden with `>!…!<` or r/anime's `[label](/s "…")` is a spoiler (5–60 words);
  untagged comments from v4's fixed "eval" half are safe, length-matched 3:1 with seed 41. Repeated passages
  and passages from a show's last included episode are removed.
- Usernames are dropped after bot filtering, and u/ mentions are replaced with a stable placeholder
  before any other cleaning.
- Friends is test-only: its four threads are cleaned into `data/dataset/friends_test.jsonl` and checked
  against the labels and hashes in `research/transfer/friends.csv`.

## Current data (offline build, 2026-12-25)

Arctic Shift returned HTTP 500 for every endpoint during this build, so `data/raw/reddit/` was seeded byte
for byte from the v4 crawl (`02_fetch_comments.py --seed data`; provenance in `data/raw/reddit/SEEDED.json`).
The v4 thread search came from PullPush, so the thread list has not been re-verified against Arctic Shift.
40 selected threads have no downloaded comments (Kaguya-sama E20–37 and Dr. Stone E36–51, newly covered by
summaries; 9 Better Call Saul and Stranger Things threads the v4 crawl skipped). Rerun `02_fetch_comments.py`
when Arctic Shift is back to fetch them.
