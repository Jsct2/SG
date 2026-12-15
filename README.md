# SpoilerGuard

SpoilerGuard estimates which episode of a show you have reached, compares page text with summaries of later episodes, and hides passages that look like future plot. Everything runs in the browser; progress data stays on the device.

## Project layout

```
extension/            the browser extension (load this folder)
  manifest.json
  spoiler_core.js     progress-aware scoring, shared with the offline evaluation
  progress_core.js    which episode to protect from (viewer progress), shared with the tests
  progress_guard.js   page scanning, masking, alert
  popup.*             choose a show and set your progress
  background.js       serves the episode catalog
  episode_catalog.json  generated: episode text, season lengths, nicknames
  spoiler_model.js    generated: decision rule weights (research/real/experiment.mjs)
  model.js            generated: old IMDb classifier, used only if spoiler_model.js is missing
scripts/              build the generated files
  fetch_wikipedia_summaries.py   -> sources/wikipedia_episode_summaries.json
  build_catalog.py               -> extension/episode_catalog.json
  crawl_reddit.py, arctic_shift.py  -> data/reddit/ (Reddit episode-discussion threads, network)
  train_classifier.py            -> extension/model.js (needs the IMDb dataset)
sources/              inputs to the catalog that are kept in git
  wikipedia_episode_summaries.json   CC BY-SA 4.0, from English Wikipedia
  aliases.json                       fan nicknames per show
research/
  rq1/                RQ1: can conventional classifiers detect implicit spoilers?
  progress/           progress-aware scoring: method notes, offline evaluation, results
  real/               real Reddit data: dataset, experiments, the shipped model
tests/                unit tests (node --test) and an end-to-end browser test (tests/e2e/)
data/                 raw datasets (not in git; see below)
```

## Install in Edge or Chrome

1. Open `edge://extensions` (or `chrome://extensions`).
2. Turn on Developer mode.
3. Choose **Load unpacked** and select the `extension` folder.
4. After pulling changes, click the extension's reload icon and refresh open pages. You do not need to remove and re-add it.

## How it works

- **Show and episode detection:** from the page URL, title and main heading (`S2E5`, `Episode 12`, show names and aliases).
- **Progress:** the scan masks plot after τ, the episode you set in the popup (or with the alert's 「我看過第 X 集」 button). Without a set episode it uses a cautious estimate from the episode pages you stayed on for 20 seconds (20th percentile of a Bayesian estimate, never above the highest such page); with no evidence at all it protects the whole show. See `extension/progress_core.js`. Up to 0.4.0 the scan used the estimate even after you set an episode, which could put τ far past your progress (episode 7 of Breaking Bad → τ = 37; `research/progress/protection.md`).
- **Decision:** a passage at your progress τ is masked when

  P(spoiler) = σ(a0 + a1·T) × σ(c0 + c1·F + c2·PN) > 0.142   (balanced; strict 0.107, relaxed 0.236)

  - T asks "is it about the story?". It is the mean spoiler weight of the words, learned from 1,674 spoiler-tagged Reddit comments (*revealed*, *died* and *flashback* score high; *beautiful* and *music* score low).
  - F and PN ask "is that story after τ?". F is the mean log ratio of each word's frequency in summaries of later episodes vs. episodes up to τ. PN is the log-odds that the passage's word pairs are new: pairs that no summary sentence up to τ uses together (*bathroom + grass*, i.e. the Leaves of Grass scene, first appears in episode 54 of Breaking Bad). Fan nicknames are expanded first ("chicken man" → Gus Fring).
  - Plot you have already watched has a high T but a low F and PN, so it stays visible. Click a masked passage to reveal it; the label says which later episode it seems to come from and which word pair is new.
  - **遮蔽強度** (sensitivity) in the popup picks the threshold. Measured on shows left out of training: strict masks 67% of spoiler-tagged comments and 41% of already-watched plot sentences, balanced 56% and 33%, relaxed 31% and 16%.
  - The weights and the way they were fitted are in `research/real/README.md`.
- **Pages with no known show:** only the first factor, σ(a0 + a1·T) > 0.245.

Automatic scanning runs on IMDb and Reddit. On other sites, open the popup and choose **掃描目前頁面** (scan this page).

## Tests

```
node --test                                    # unit tests in tests/
node research/progress/protection.mjs          # which episode the scan protects from, 0.4.0 vs now
npm install --no-save playwright && npx playwright install chromium
node tests/e2e/extension.e2e.mjs               # loads extension/ in Chromium and checks the masks on a Reddit-style page
```

The end-to-end test never contacts Reddit: it answers every `https://www.reddit.com/` request with a fixture page (a Breaking Bad episode-7 thread with a reaction, two comments about episode 7 and three about later episodes). Branded Google Chrome 137+ ignores `--load-extension`; use Playwright's Chromium or Chrome for Testing (`SG_CHROME=/path/to/chrome`).

## Research

- `research/rq1/`: classical classifiers (Naive Bayes, logistic regression, linear SVM) on an implicit-spoiler test set. Run `python3 research/rq1/rq1_evaluation.py`; results go to `research/rq1/rq1_results.md`. IMDb conditions run only when the IMDb data is present.
- `research/REPORT.md`: short team report on the method, equations and tuning.
- `research/real/`: the real-data model. Run `python3 scripts/crawl_reddit.py`, `python3 research/real/build_dataset.py`, `node research/real/experiment.mjs`. Results go to `research/real/results.md`; the script also writes `extension/spoiler_model.js`.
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
- `data/reddit/`: written by `scripts/crawl_reddit.py` (comment text of the crawled threads).

## Limits

- The episode model knows 13 shows. Text that paraphrases events without the summaries' vocabulary (implicit spoilers) is mostly missed; see `research/progress/results.md`.
- About a third of past-plot sentences are still masked (see `research/real/README.md`).
- Masking works on whole blocks (comments, paragraphs), not single sentences.
- Progress estimates and scores are hints, not guarantees.
