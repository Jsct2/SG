# Real-data spoiler model

This is the previous two-factor model (`extension/spoiler_model.js`). Its language component still handles unknown shows. Known shows now use the [gated timeline model](../transfer/README.md).

## Data: Reddit spoiler tags as labels (distant supervision)

- **Crawl** (`scripts/crawl_reddit.py`): episode-discussion threads for 10 shows (r/anime, r/betterCallSaul, r/StrangerThings, r/arcane). Threads come from PullPush and comment trees from Arctic Shift. The result is 364 threads and 266,189 comments. `threads.json` lists the thread IDs. Full threads and fan-language data stay in `data/reddit/`. The [v4 snapshot](../../data/v4/README.md) contains the selected training passages.
- **Labels** (`build_dataset.py`):
  - Reddit spoiler markup (`>!…!<`, or r/anime's older `[…](/s "…")`) marks text the writer thought would spoil someone. A tagged span is a **spoiler passage**.
  - A comment without markup is a **safe passage**. It is length-matched to the spoiler passages, 3 per spoiler.
  - A thread for episode E is treated as if the viewer’s cutoff were **τ = E**.
- **Comment split.** Among untagged comments, one half by comment ID supplies fan-language text for experimental episode models and the other supplies control passages. Tagged spans supply positive examples and never enter an episode model.
- **Result:** 1,674 spoiler passages and 5,022 safe passages. Per-show counts are in `dataset.md`.

## Model

The notation follows the slides. The passage is $d$, its event episode is $e(d)$, and the viewer has seen through episode $\tau$. Class $c$ is spoiler and $\bar c$ is safe. For a plot sentence in Test P, its label is $c$ when $e(d)>\tau$.

```math
P(c \mid d,\tau)=\sigma(a_0+a_1 T(d))\cdot\sigma\big(b_0+b_1\widetilde F(d,\tau)+b_2 G(d,\tau)\big),
\qquad \sigma(x)=\frac{1}{1+e^{-x}}.
```

- $T(d)$ is the average Naive Bayes term log-ratio $\log[P(t\mid c)/P(t\mid\bar c)]$ over terms with trained weights. It uses Reddit spoiler tags and add-one smoothing.
- $F(d,\tau)$ is the slides’ log-likelihood ratio of the summary language models $M_{>\tau}$ and $M_{\le\tau}$, averaged over the $n_d$ terms in $d$ recognized by the summary index. Smoothing is Lidstone with $\lambda=0.5$. The fitted version uses $\widetilde F(d,\tau)=F(d,\tau)n_d/(n_d+4)$ to reduce the influence of sparse overlaps.
- $G(d,\tau)$ is the best future summary-sentence similarity minus the best past similarity. Each match needs two distinct shared terms and uses episode IDF $\log(1+N/df)$ for words and unordered pairs within five content-token positions. If $W_{\mathrm{shared}}$ and $W_d$ are the weights of shared and known query words, and $C_{\mathrm{pair}}\in[0,1]$ is the weighted share of known query pairs matched, then similarity is $W_{\mathrm{shared}}/(W_d+8)\cdot(1+0.5C_{\mathrm{pair}})$. The pair contribution is zero when the query has no indexed pairs. Both features use the catalog’s nickname expansions.

The $a$ coefficients are fitted on tagged and untagged Reddit passages with out-of-show $T(d)$ scores. The $b$ coefficients are fitted on summary sentences labeled by whether $e(d)>\tau$. Masking requires evidence in both vocabularies and at least one later episode in the catalog. The F1-maximizing threshold is fitted on the training shows’ Reddit and plot data together. For an unknown show, the model uses the first factor when it has at least one recognized term. See [the fitted coefficients and thresholds](results.md#final-model-fitted-on-all-shows).

## Evaluation: leave-one-show-out, two tests

Each held-out show is scored by a model trained on the other shows, as if the show had just been added. Seven shows have at least 30 spoiler passages and are evaluated. The other three are used for training only.

- **R (Reddit):** spoiler-tagged vs. other comments. This tests "does it sound like a spoiler?".
- **P (plot sentences).** The 6,546 sentence–cutoff pairs come from summary sentences scored at 25%, 50% and 75% of each show. The positive label is $e(d)>\tau$. The sentence’s own episode is held out of the summaries used to score it.

| Model | Test R AUC | Test P AUC | Past plot masked at 77% future-plot recall |
|---|---:|---:|---:|
| Slides’ $T \times F$ baseline | 0.719 | 0.782 | 34.1% |
| Evidence guards and $\widetilde F$ | 0.728 | 0.786 | 33.5% |
| Revised model with $G$ | 0.731 | 0.805 | 29.4% |

In a paired test, 1,033 Reddit summary sentences are scored using Wikipedia as the reference at $\tau=e(d)-1$ and $\tau=e(d)$. The revised rule masks before the event and shows the same sentence after it in 23.1% of pairs, up from 19.2% for the baseline. The thresholds come from each fold’s training shows. See [the results and ablations](results.md).

## Limits

- Spoiler tags are noisy labels. People tag speculation and manga talk, and some leave spoilers untagged. We have no hand-labelled check (Cohen's κ) yet.
- Most data is anime from r/anime. Better Call Saul, Stranger Things and Arcane have too few tagged spoilers (10–22) to evaluate.
- P uses summary sentences, which are more literal than real comments. In the 72-row authored RQ1 stress test the revised model’s AUC is 0.556, compared with 0.563 for the slide baseline. It flags 12 of 24 implicit spoilers and 20 of 48 safe examples.

## Rerun

```
python3 scripts/crawl_reddit.py              # network; resumes; writes data/reddit/
python3 research/real/build_dataset.py       # -> data/reddit/units.jsonl, dataset.md
node research/real/experiment.mjs            # -> results.md, model_weights.json, extension/spoiler_model.js
```
