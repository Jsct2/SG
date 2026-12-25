# v5 data pipeline

```bash
python3 pipeline/run.py              # download what is missing, then rebuild everything
python3 pipeline/run.py --offline    # rebuild cache/clean and data/ from cache/raw only
python3 -m unittest discover -s tests/pipeline
```

| Step | Reads | Writes |
|---|---|---|
| `01_fetch_summaries.py` | `config/shows.json` | `cache/raw/wikipedia/<show>/<revision>.json` |
| `02_fetch_comments.py` | `config/shows.json` | `cache/raw/reddit/` (search results, comment trees, Friends test threads) |
| `03_clean.py` | `cache/raw/`, config | `cache/clean/` tidy tables, report, source list |
| `04_build_dataset.py` | `cache/clean/`, config, `sources/` | `data/shows/<show>/`, `extension/episode_catalog.json` |
| `05_validate.py` | everything above | `data/MANIFEST.json` (only if every check passes) |

Each step runs alone, reuses cached downloads and never reads its own earlier output. `cache/` is
git-ignored: it holds raw Reddit threads and full comment tables. The output layout is described in
[data/README.md](../data/README.md). `tokenize.cjs` runs the extension's tokenizer for the dictionaries.

## Sources

1. **Episode summaries**: English Wikipedia episode tables, fetched with the MediaWiki API by the revision IDs
   pinned in `config/shows.json` (CC BY-SA 4.0). No other episode text enters the catalog.
2. **Reddit comments**: Arctic Shift thread search and comment trees (`pipeline/arctic_shift.py`).
3. **Nicknames**: `sources/aliases.json`. **Friends test labels**: `sources/friends_labels.csv`.

## Rules

- A show is included only if every episode from 1 to its last summary has a Wikipedia summary. Rows that
  are not episodes (recaps numbered like 13.5, OVA tables whose numbering restarts) are skipped and listed
  in `data/MANIFEST.json`.
- Labels are v4's: text hidden with `>!…!<` or r/anime's `[label](/s "…")` is a spoiler (5–60 words);
  untagged comments from v4's fixed "eval" half are safe, length-matched 3:1 with seed 41. Repeated passages
  and passages from a show's last included episode are removed.
- Usernames are dropped after bot filtering, and u/ mentions are replaced with a stable placeholder
  before any other cleaning.
- Friends is test-only: never used for training, the dictionary, thresholds or design choices.

## Current data (offline build, 2026-12-25)

Arctic Shift returned HTTP 500 for every endpoint during this build, so `cache/raw/reddit/` was seeded byte
for byte from the v4 crawl (`02_fetch_comments.py --seed`; provenance in `cache/raw/reddit/SEEDED.json`).
The v4 thread search came from PullPush, so the thread list has not been re-verified against Arctic Shift.
Every selected thread of the three training shows has its comments.
