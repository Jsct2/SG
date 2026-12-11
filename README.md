# SpoilerGuard

SpoilerGuard estimates which episode you have likely seen, compares page text with later episode summaries, and hides passages that look like future plot details. Episode analysis and progress data stay in the browser.

## Install in Edge

1. Open edge://extensions.
2. Enable Developer mode.
3. Choose Load unpacked and select this folder.
4. After code changes, use the extension reload icon and refresh the open page.

## How progress works

- The extension recognizes works from page titles, headings, and URLs.
- A prior favors older episodes as more likely to have been watched. Reading an episode-specific page for 20 seconds adds a weaker browsing signal to the local Bayesian estimate.
- The popup lets you choose a catalog work and set your confirmed episode. On a recognized episode page, you can mark that episode as watched directly.
- The spoiler score compares how likely a passage's terms are under summaries after your conservative progress estimate versus summaries up to that point.
- The extension masks likely future plot details. Click a mask to reveal it. If you confirm that you have seen a flagged episode, progress is updated and the page is rescanned.

## Current scope

- The episode-summary catalog includes 13 works and 496 episode summaries from the supplied Reddit dataset.
- Automatic scanning is enabled on IMDb and Reddit. The episode-aware model works only for works found in the bundled catalog.
- On pages without a catalog match, a general IMDb review classifier is used as a fallback.
- Page layouts and wording affect detection. The progress estimate and spoiler score are hints, not guarantees.

## Rebuild local data

The extension loads episode_catalog.json. To regenerate it from the supplied source data, keep the original dataset at data/archive (1)/matching/handlabeled_only/summaries.json and run:

    python build_catalog.py

The dataset files themselves are not needed after the catalog has been generated.

The fallback text classifier can be rebuilt from data/archive/IMDB_reviews.json by running:

    python train_classifier.py
