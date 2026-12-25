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
| `04_build_dataset.py` | `cache/clean/`, config, `sources/aliases.json` | `data/`, `extension/episode_catalog.json` |
| `05_validate.py` | everything above | `data/MANIFEST.json` (only if every check passes) |

Each step runs alone, reuses cached downloads and never reads its own earlier output. `cache/` is
git-ignored: it holds raw Reddit threads and full comment tables.

## Shows

Three training shows and one test show, in `config/shows.json`:

| Show | Role | Episodes | Documents | Tagged (1) | Safe (0) |
|---|---|---:|---:|---:|---:|
| Attack on Titan | train | 94 | 1,058 | 257 | 801 |
| Demon Slayer | train | 63 | 763 | 190 | 573 |
| My Hero Academia | train | 159 | 2,204 | 545 | 1,659 |
| Friends | test only | 236 | 312 test | | |

## Output: `data/` (the PA-2/PA-3 layout)

```
data/
  documents/1.txt … 4025.txt   one Reddit passage per file: the training documents
  documents.txt                doc_id  show  episode  source_comment
  training.txt                 "1 <doc ids>" (spoiler-tagged) and "0 <doc ids>" (safe), one class per line
  dictionary.txt               t_index  term  df   (unigrams and bigrams in 5+ documents)
  summaries/<show>/<n>.txt     Wikipedia summary of episode n
  summaries.txt                show  episode  season  episode_in_season  revision_id  title
  test/1.txt … 312.txt         Friends comments, unchanged (never used for training)
  test.txt                     "safe …", "explicit …", "implicit …", "unclear …" with test doc ids
  MANIFEST.json                counts, report, file and folder hashes, sources
```

- `episode` in `documents.txt` is the episode whose discussion thread the comment came from: it stands in
  for the commenter's progress τ.
- `dictionary.txt` uses the model's own tokenizer (`SpoilerCore.lexicalTokens`, via `pipeline/tokenize.cjs`)
  and the model's `min_df` of 5, over all training documents. Leave-one-show-out folds must refit the
  vocabulary on their training shows only, so this file is the vocabulary of the final model.
- `test/` holds the Friends comments exactly as in `research/transfer/friends.csv` (hashes checked).

## Sources

1. **Episode summaries**: English Wikipedia episode tables, fetched with the MediaWiki API by the revision IDs
   pinned in `config/shows.json` (CC BY-SA 4.0). No other episode text enters the catalog.
2. **Reddit comments**: Arctic Shift thread search and comment trees (`pipeline/arctic_shift.py`).
3. **Nicknames**: `sources/aliases.json`.

## Rules

- A show is included only if every episode from 1 to its last summary has a Wikipedia summary. Rows that
  are not episodes (recaps numbered like 13.5, OVA tables whose numbering restarts) are skipped and listed
  in `cache/clean/report.json` and `data/MANIFEST.json`.
- Labels are v4's: text hidden with `>!…!<` or r/anime's `[label](/s "…")` is a spoiler (5–60 words);
  untagged comments from v4's fixed "eval" half are safe, length-matched 3:1 with seed 41. Repeated passages
  and passages from a show's last included episode are removed.
- Usernames are dropped after bot filtering, and u/ mentions are replaced with a stable placeholder
  before any other cleaning.
- Friends is test-only: never used for training, the dictionary, thresholds or design choices.

## Current data (offline build, 2026-12-25)

Arctic Shift returned HTTP 500 for every endpoint during this build, so `cache/raw/reddit/` was seeded byte
for byte from the v4 crawl (`02_fetch_comments.py --seed data`; provenance in `cache/raw/reddit/SEEDED.json`).
The v4 thread search came from PullPush, so the thread list has not been re-verified against Arctic Shift.
Every selected thread of the three training shows has its comments.
