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
P(spoiler | s, τ) = σ(a0 + a1·T(s)) × σ(c0 + c1·F(s, τ) + c2·PN(s, τ))        σ(x) = 1 / (1 + e^(−x))
                  = P(about the story) × P(that story is after τ)

T(s)     = (1/n) Σ_w log P(w | spoiler) / P(w | safe)          Naive Bayes word weights, add-1 smoothing, from Reddit spoiler tags
F(s, τ)  = (1/n) Σ_w log P(w | θ_future) / P(w | θ_past)       SpoilerCore.spoil on the episode summaries, add-0.5 smoothing
PN(s, τ) = log (new pairs + 0.5) / (old pairs + 0.5)            SpoilerCore.novelty: pairs of distinctive words of s that some
                                                                 summary sentence uses together; new = first together after τ

a0 = −0.863, a1 = 4.738, c0 = 0.010, c1 = 2.181, c2 = 0.519;  flag when P > 0.142 (balanced)
sensitivity presets: strict 0.107, balanced 0.142, relaxed 0.236
unknown show (no F, PN):  P = σ(a0 + a1·T),  flag when P > 0.245
```

How to read it:

- **T** is high for words that people put behind spoiler tags. Examples: *revealed, chapter, later, died, flashback, backstory*. It is low for reaction words: *beautiful, quality, music, watched*.
- **F** is high when the passage's words are more typical of episodes after τ than of episodes up to τ. When F = 0 there is no evidence either way.
- **PN** asks whether the passage puts things together that the story only puts together later. F compares how often each word appears before and after τ, so a character introduced just before τ, who is mentioned more in later summaries, makes plot from the episode just watched look like future plot. PN instead checks first appearances of word pairs: *hank + heisenberg* or *bathroom + grass* (Leaves of Grass) first share a summary sentence in episode 54 of Breaking Bad, although each word appears earlier. PN = 0 when the passage has no known pairs; it is negative when its pairs are all old. The extension shows the rarest new pair when it masks a passage ("「bathroom + grass」第 54 集才一起出現").
- **A passage is flagged only if both factors are large.** Past plot gets high T but low F and PN, so it stays visible. A reaction gets low T, so it stays visible.

Each factor is fitted on the data that answers its question:
- a0 and a1: tagged vs. untagged Reddit passages.
- c0, c1 and c2: summary sentences from episodes after τ vs. up to τ.

The balanced threshold maximizes F1 on both sets together. The other presets: strict catches at least 70% of the training spoiler tags, relaxed masks at most 15% of the training past-plot sentences. The weights barely change when any one show is left out (a1 4.40–4.73, c1 1.98–2.28, c2 0.49–0.55).

## Evaluation: leave-one-show-out, two tests

Each held-out show is scored by a model trained on the other shows, as if the show had just been added. Seven shows have at least 30 spoiler passages and are evaluated. The other three are used for training only.

- **R (Reddit):** spoiler-tagged vs. other comments. This tests "does it sound like a spoiler?".
- **P (plot sentences):** 6,546 summary sentences, scored for viewers at 25%, 50% and 75% of each show. A sentence counts as a spoiler when its episode is after τ, and its own episode is held out of every model. This tests "is this plot from the future?", which R hardly covers: safe Reddit comments are mostly reactions, so a model that flags all plot narration does well on R.

| Model | AUC on R | AUC on P | Tagged spoilers flagged | Safe comments flagged | Future plot flagged | Past plot flagged | Recent past plot flagged |
|---|---:|---:|---:|---:|---:|---:|---:|
| IMDb classifier (old fallback) | 0.547 | – | – | – | – | – | – |
| 0.2.0 scorer | 0.582 | – | – | – | – | – | – |
| T only | 0.747 | 0.509 | – | – | – | – | – |
| σ(b0 + b1·T + b2·F_top), fitted on R only | 0.774 | 0.666 | 64% | 25% | 80% | **61%** | 72% |
| σ(a0 + a1·T) × σ(c0 + c1·F) (0.4.0) | 0.719 | 0.782 | 56% | 23% | 77% | **35%** | 57% |
| **σ(a0 + a1·T) × σ(c0 + c1·F + c2·PN) (0.5.0, shipped)** | 0.727 | 0.795 | 56% | 23% | 77% | **33%** | 54% |

Recent past plot = sentences from the episode the viewer just watched or the two before it: the plot people discuss right after watching, and the hardest for F.

The first combined model is an earlier version. It had the best R score, but it hid 61% of past plot. In a browser test on a Breaking Bad page it masked comments about episodes the viewer had already seen. The factored model gives up some recall on R and roughly halves that error. PN keeps R and future-plot recall where they were and masks less past plot. At exactly the same recall (held-out scores pooled, `results.md`), past plot masked falls from 29.6% to 27.2%, recent past plot from 50.4% to 45.6%, and safe comments flagged from 22.3% to 20.3%.

**Sensitivity presets** (held-out means; the popup shows the first and last columns):

| Preset | Tagged spoilers flagged | Safe comments flagged | Future plot flagged | Past plot flagged | Recent past plot flagged |
|---|---:|---:|---:|---:|---:|
| strict | 67% | 34% | 84% | 41% | 62% |
| balanced (default) | 56% | 23% | 77% | 33% | 54% |
| relaxed | 31% | 7% | 54% | 16% | 28% |

Other ideas we tested (all in `results.md`):
- F built from fan-comment words, as raw text, the top 400 words, or 400/1000 TF-IDF-selected words.
- IDF-weighted F.
- Query likelihood (Dirichlet, μ = 500).
- Nearest episode by TF-IDF cosine.
- First-mention rate.
- A calibrated threshold δ(τ).
- A T×F interaction term.
- Word novelty U (share of words first used after τ): with PN it adds nothing at the same recall.
- Semantic matching F_sem (`semantic_scores.py`, sentence embeddings, best cosine to summary sentences after τ minus before τ): with F alone, past plot masked at the same recall falls to 25.1%, and to 23.2% with U and PN. It needs a 23 MB embedding model in the browser, so it does not ship.
- A recency-weighted past model (more weight on the last 3–10 episodes): less masking of recent plot, but more of older plot; no gain over F + PN.

Fan words help R (best: 0.785) but hurt P, because they make "about this episode" look like "about the future".

## Limits

- Spoiler tags are noisy labels. People tag speculation and manga talk, and some leave spoilers untagged. We have no hand-labelled check (Cohen's κ) yet.
- Most data is anime from r/anime. Better Call Saul, Stranger Things and Arcane have too few tagged spoilers (10–22) to evaluate.
- P uses summary sentences, which are more literal than real comments. On the 72-row RQ1 implicit-spoiler set, the model reaches only AUC 0.57 (0.4.0: 0.56); the set is too small to tell models apart (95% intervals about ±0.14).
- About half of the plot from the episodes just watched is still masked at the balanced setting; the relaxed preset brings it to 28%, at the cost of half the spoiler tags.

## Rerun

```
python3 scripts/crawl_reddit.py              # network; resumes; writes data/reddit/
python3 research/real/build_dataset.py       # -> data/reddit/units.jsonl, dataset.md
node research/real/experiment.mjs            # -> results.md, model_weights.json, extension/spoiler_model.js

# optional semantic feature (pip install fastembed)
node research/real/experiment.mjs --dump-semantic && python3 research/real/semantic_scores.py && node research/real/experiment.mjs
```

The data can be rebuilt without Reddit's API: `research/real/threads.json` lists the threads, and Arctic Shift serves their comment trees. The crawler writes each show's threads in that order; `build_dataset.py` samples safe passages with a fixed seed, so the same order reproduces `dataset.md` and `results.md` exactly (checked on 2026-12-15).
