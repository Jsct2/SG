# Real-data spoiler model

The shipped decision rule (`extension/spoiler_model.js`) is trained and tested here on real Reddit comments.

## Data: Reddit spoiler tags as labels (distant supervision)

- **Crawl** (`scripts/crawl_reddit.py`): episode-discussion threads for 10 shows (r/anime, r/betterCallSaul, r/StrangerThings, r/arcane). Threads come from PullPush and comment trees from Arctic Shift. The result is 364 threads and 266,189 comments. `threads.json` lists the thread IDs. Comment text stays in `data/reddit/` and is not in git.
- **Labels** (`build_dataset.py`):
  - Reddit spoiler markup (`>!…!<`, or r/anime's older `[…](/s "…")`) marks text the writer thought would spoil someone. A tagged span is a **spoiler passage**.
  - A comment without markup is a **safe passage**. It is length-matched to the spoiler passages, 3 per spoiler.
  - Every comment in episode E's thread is written for viewers who have seen E, so the viewer's progress is **τ = E**.
- **Two halves:** each thread is split 50/50 by comment ID. One half provides fan-language text for the episode models; the other provides test passages. Spoiler spans never enter an episode model.
- **Result:** 1,674 spoiler passages and 5,022 safe passages. Per-show counts are in `dataset.md`.

## Model

```
P(spoiler | s, τ) = σ(a0 + a1·T(s)) × σ(c0 + c1·F(s, τ))        σ(x) = 1 / (1 + e^(−x))
                  = P(about the story) × P(that story is after τ)

T(s)    = (1/n) Σ_w log P(w | spoiler) / P(w | safe)               Naive Bayes word weights, add-1 smoothing, from Reddit spoiler tags
F(s, τ) = (1/n) Σ_w log P(w | θ_future) / P(w | θ_past)            SpoilerCore.spoil on the episode summaries, add-0.5 smoothing

a0 = −0.863, a1 = 4.738, c0 = −0.049, c1 = 2.824;  flag when P > 0.128
unknown show (no F):  P = σ(a0 + a1·T),  flag when P > 0.245
```

How to read it:

- **T** is high for words that people put behind spoiler tags. Examples: *revealed, chapter, later, died, flashback, backstory*. It is low for reaction words: *beautiful, quality, music, watched*.
- **F** is high when the passage's words are more typical of episodes after τ than of episodes up to τ. When F = 0 there is no evidence either way, and the second factor is σ(−0.05) ≈ 0.5.
- **A passage is flagged only if both factors are large.** Past plot gets high T but low F, so it stays visible. A reaction gets low T, so it stays visible.

Each factor is fitted on the data that answers its question:
- a0 and a1: tagged vs. untagged Reddit passages.
- c0 and c1: summary sentences from episodes after τ vs. up to τ.

The threshold maximizes F1 on both sets together. The weights barely change when any one show is left out (a1 4.40–4.73, c1 2.51–2.94).

## Evaluation: leave-one-show-out, two tests

Each held-out show is scored by a model trained on the other shows, as if the show had just been added. Seven shows have at least 30 spoiler passages and are evaluated. The other three are used for training only.

- **R (Reddit):** spoiler-tagged vs. other comments. This tests "does it sound like a spoiler?".
- **P (plot sentences):** 6,546 summary sentences, scored for viewers at 25%, 50% and 75% of each show. A sentence counts as a spoiler when its episode is after τ, and its own episode is held out of every model. This tests "is this plot from the future?", which R hardly covers: safe Reddit comments are mostly reactions, so a model that flags all plot narration does well on R.

| Model | AUC on R | AUC on P | Tagged spoilers flagged | Safe comments flagged | Future plot flagged | Past plot flagged |
|---|---:|---:|---:|---:|---:|---:|
| IMDb classifier (old fallback) | 0.547 | – | – | – | – | – |
| 0.2.0 scorer | 0.582 | – | – | – | – | – |
| T only | 0.747 | 0.509 | – | – | – | – |
| σ(b0 + b1·T + b2·F_top), fitted on R only | 0.774 | 0.666 | 64% | 25% | 80% | **61%** |
| **σ(a0 + a1·T) × σ(c0 + c1·F) (shipped)** | 0.719 | 0.782 | 56% | 23% | 77% | **35%** |

The first combined model is the earlier version on this branch. It had the best R score, but it hid 61% of past plot. In a browser test on a Breaking Bad page it masked comments about episodes the viewer had already seen. The factored model gives up some recall on R and roughly halves that error. On the same page it hides the 3 future-plot comments and shows the 2 past-plot comments and the neutral one.

Other ideas we tested (all in `results.md`):
- F built from fan-comment words, as raw text, the top 400 words, or 400/1000 TF-IDF-selected words.
- IDF-weighted F.
- Query likelihood (Dirichlet, μ = 500).
- Nearest episode by TF-IDF cosine.
- First-mention rate.
- A calibrated threshold δ(τ).
- A T×F interaction term.

Fan words help R (best: 0.785) but hurt P, because they make "about this episode" look like "about the future". On P, nothing beats F on summaries alone.

## Limits

- Spoiler tags are noisy labels. People tag speculation and manga talk, and some leave spoilers untagged. We have no hand-labelled check (Cohen's κ) yet.
- Most data is anime from r/anime. Better Call Saul, Stranger Things and Arcane have too few tagged spoilers (10–22) to evaluate.
- P uses summary sentences, which are more literal than real comments. On the 72-row RQ1 implicit-spoiler set, the model reaches only AUC 0.56.

## Rerun

```
python3 scripts/crawl_reddit.py              # network; resumes; writes data/reddit/
python3 research/real/build_dataset.py       # -> data/reddit/units.jsonl, dataset.md
node research/real/experiment.mjs            # -> results.md, model_weights.json, extension/spoiler_model.js
```
