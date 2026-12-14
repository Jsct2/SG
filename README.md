# SpoilerGuard

SpoilerGuard estimates which episode of a show you have reached, compares page text with summaries of later episodes, and hides passages that look like future plot. Everything runs in the browser; progress data stays on the device.

## Project layout

```
extension/            the browser extension (load this folder)
  manifest.json
  spoiler_core.js     progress-aware scoring, shared with the offline evaluation
  progress_guard.js   page scanning, progress estimate, masking, alert
  popup.*             choose a show and set your progress
  background.js       serves the episode catalog
  episode_catalog.json  generated: episode text, season lengths, nicknames
  model.js            generated: fallback classifier for pages with no known show
scripts/              build the generated files
  fetch_wikipedia_summaries.py   -> sources/wikipedia_episode_summaries.json
  build_catalog.py               -> extension/episode_catalog.json
  train_classifier.py            -> extension/model.js (needs the IMDb dataset)
sources/              inputs to the catalog that are kept in git
  wikipedia_episode_summaries.json   CC BY-SA 4.0, from English Wikipedia
  aliases.json                       fan nicknames per show
research/
  rq1/                RQ1: can conventional classifiers detect implicit spoilers?
  progress/           progress-aware scoring: method notes, offline evaluation, results
data/                 raw datasets (not in git; see below)
```

## Install in Edge or Chrome

1. Open `edge://extensions` (or `chrome://extensions`).
2. Turn on Developer mode.
3. Choose **Load unpacked** and select the `extension` folder.
4. After pulling changes, click the extension's reload icon and refresh open pages. You do not need to remove and re-add it.

## How it works

- **Show and episode detection:** from the page URL, title and main heading (`S2E5`, `Episode 12`, show names and aliases).
- **Progress estimate:** a prior that favours older episodes, updated by confirmed progress (popup or alert button) and by reading an episode page for 20 seconds. Scanning uses a cautious estimate (20th percentile).
- **Spoiler score:** two word-frequency models are built from episode summaries, one for episodes up to your progress and one for later episodes. A passage scores high when its words are more typical of later episodes. Fan nicknames are expanded first ("chicken man" → Gus Fring).
- **Decision:** the threshold is calibrated for your progress point so that about 10% of already-watched summary sentences would be flagged. Flagged passages are masked; click to reveal.
- **Pages with no known show:** a general IMDb-trained classifier is the fallback.

Automatic scanning runs on IMDb and Reddit. On other sites, open the popup and choose **掃描目前頁面** (scan this page).

## Research

- `research/rq1/`: classical classifiers (Naive Bayes, logistic regression, linear SVM) on an implicit-spoiler test set. Run `python3 research/rq1/rq1_evaluation.py`; results go to `research/rq1/rq1_results.md`. IMDb conditions run only when the IMDb data is present.
- `research/REPORT.md`: short team report on the method, equations and tuning.
- `research/progress/`: offline evaluation of the progress-aware scorer against the 0.2.0 scorer. Run `node research/progress/evaluate.mjs`; results go to `research/progress/results.md`. The README there explains the method and its changes.

Both need only Python 3.9+ (standard library) and Node 18+.

## Rebuild the generated files

```
python3 scripts/fetch_wikipedia_summaries.py   # optional: refresh Wikipedia summaries (network)
python3 scripts/build_catalog.py               # merge Reddit + Wikipedia summaries and nicknames
python3 scripts/train_classifier.py            # fallback classifier; needs the IMDb dataset
```

`build_catalog.py` reads the Reddit summaries from `data/archive (1)/matching/handlabeled_only/summaries.json` when it exists, and otherwise reuses the Reddit text already in the catalog, so it runs without the raw dataset.

## Datasets (not in git)

Place the raw datasets under `data/`:

- `data/archive/IMDB_reviews.json`: IMDb spoiler reviews (for `train_classifier.py` and the RQ1 IMDb conditions).
- `data/archive (1)/`: Reddit episode-discussion dataset (episode summaries and hand-labeled comments).

## Limits

- The episode model knows 13 shows. Text that paraphrases events without the summaries' vocabulary (implicit spoilers) is mostly missed; see `research/progress/results.md`.
- Masking works on whole blocks (comments, paragraphs), not single sentences.
- Progress estimates and scores are hints, not guarantees.
