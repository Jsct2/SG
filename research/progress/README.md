# Progress-aware spoiler scoring

Whether a sentence is a spoiler depends on how far the viewer has watched. "Gus dies" spoils Season 3 viewers and means nothing to someone who has finished Season 4. This line of work scores every sentence against the viewer's progress τᵤ (the last episode they have watched).

## Current method (`extension/spoiler_core.js`)

The extension and the evaluation share one module. Compared with the prototype below:

1. **Additive smoothing instead of Dirichlet smoothing.** P(w | θ_D) = (c(w, D) + 0.5) / (|D| + 0.5·|V|). Dirichlet smoothing pulls both models toward the whole-show distribution P(w | C), and that distribution includes the future episodes. A word that only occurs in the future therefore gets probability in θ_past too, which blurs the contrast. This hurts most when one side is small (Arcane: AUC below 0.5).
2. **Unseen words are skipped, with no length correction.** The correction subtracted log((|D_past|+μ)/(|D_future|+μ)) from each word. Algebraically that reduces the score to a ratio of raw counts, ignoring how much text each side has, so a word spread evenly over the show still looks like a future word whenever the future is longer. Leaving unseen words out of the mean achieves what the correction was for: they carry no evidence and score nothing.
3. **Threshold calibrated per progress point.** For a viewer at τ, the threshold is the 90th percentile of held-out scores of summary sentences from episodes ≤ τ, which caps the false-positive rate on known-safe text at about 10%. This addresses limitation 2 below.
4. **Nickname expansion** (`sources/aliases.json`), aimed at limitation 3 below. It did not help on the RQ1 test set.
5. **Fuller episode text.** The Reddit summary dataset skips whole seasons (Breaking Bad starts at episode 42). Wikipedia summaries fill the gaps (`scripts/fetch_wikipedia_summaries.py`).

## Evaluation (`evaluate.mjs` → `results.md`)

Run `node research/progress/evaluate.mjs`. It compares the 0.2.0 scorer and the current core in three settings:

- **A. Wikipedia model, Reddit summary sentences:** models from Wikipedia summaries, test sentences from Reddit summaries of the same episodes. Nothing is held out, as in real use.
- **B. Leave-one-episode-out on Reddit summaries,** all 13 shows.
- **C. The RQ1 implicit-spoiler test set.**

Methodology note: in leave-one-out, removing the held-out episode shrinks only the side it belongs to (past or future). Any score that depends on those lengths then learns which side the sentence came from. That inflated the 0.2.0 scorer from 0.65 to 0.75 AUC in an early run. `evaluate.mjs` now keeps the lengths at full size.

Main results (see `results.md` for details): A: core 0.783 vs 0.2.0 0.777 AUC. B: core 0.686 vs 0.648 AUC, with false-positive rate 0.10 vs 0.23. C: every summary-based scorer is near chance (0.42–0.51). The progress-agnostic Reddit classifier from RQ1 reaches 0.80, so implicit spoilers need more than vocabulary overlap with summaries.

The extension now uses this score as F, one of the two factors of the decision rule trained on real Reddit data (`research/real/README.md`). The calibrated threshold in item 3 is used only when `spoiler_model.js` is missing.

## Original prototype (`progress_lm.js`, `wikipedia_experiment.js`)

The sections below describe the first prototype and its Breaking Bad experiment. They are kept for the record; the method has since changed as described above.

## Method

Build two language models from per-episode text: θ_past from episodes 1..τᵤ, θ_future from episodes after τᵤ. A sentence s is scored by how much more it resembles the future than the past:

```
Spoil(s | τᵤ) = (1/|s|) Σ_{w∈s} [ log P(w | θ_future) / P(w | θ_past)  −  log (|D_past| + μ) / (|D_future| + μ) ]

P(w | θ_D) = ( c(w, D) + μ · P(w | C) ) / ( |D| + μ )        Dirichlet smoothing, μ = 2000
```

The second term corrects a length bias in Dirichlet smoothing. Without it, a word that appears in neither range still scores as a spoiler whenever the past is much longer than the future (late in a show), because the smoothed probability of an unseen word is μ·P(w|C)/(|D|+μ). With it, unseen words score exactly 0.

Labels come for free: a sentence describing episode e is a spoiler for every viewer with τᵤ < e.

## Experiment (Breaking Bad, Wikipedia episode summaries)

- 62 episodes, 545 sentences, 6,536 content words.
- Leave-one-episode-out: each sentence from episode e is scored with episode e removed from both models, so the method never sees the sentence's own source.
- Baseline: the current `model.js` (TF-IDF + logistic regression trained on IMDb reviews), which gives the same score whatever the viewer's progress.
- Metric: AUC for separating future sentences (spoilers) from past ones (safe).

| Watched up to | Spoilers / safe | Progress LM AUC | Baseline AUC |
|---|---|---|---|
| S1E7 | 476 / 69 | 0.649 | 0.461 |
| S2E7 | 412 / 133 | 0.753 | 0.493 |
| S2E13 | 364 / 181 | 0.801 | 0.528 |
| S3E13 | 249 / 296 | 0.761 | 0.523 |
| S4E13 | 142 / 403 | 0.756 | 0.501 |
| S5E8 | 75 / 470 | 0.628 | 0.456 |

The baseline is at chance (≈0.5) because a progress-agnostic score cannot tell "already seen" from "not yet seen".

Example: "Hector's bell sets off a bomb that kills Gus." scores +1.44 after S1, +0.09 after S3, −1.04 after S4 (Gus dies in S4E13). The baseline gives 0.59 at every point.

## Known limitations / next steps

1. **Bag of words cannot see new relations between old entities.** "Hank realises that Walt is Heisenberg" scores ≈0 after S3 because Hank, Walt and Heisenberg are all familiar by then; the spoiler is that they co-occur. Next step: add entity pairs as terms (e.g. `hank+heisenberg`) so a first co-occurrence becomes a future-only term.
2. **A fixed threshold of 0 does not transfer across progress points.** Late in the show the future model is small, scores shrink and recall at δ = 0 drops to 0 at S5E8. Calibrate δ per τᵤ (for example a z-score against the scores of past sentences).
3. **Domain shift.** Models are built from plot summaries; comments are shorter and use nicknames. The Reddit episode-comment corpus (data/archive (1)/matching) can replace or augment the summaries.

## Files

- `progress_lm.js`: the scoring module (works in Node and the browser).
- `wikipedia_experiment.js`: reproduces the table. Paste `progress_lm.js` and then this file into the DevTools console on any en.wikipedia.org page.
