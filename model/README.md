# RQ1 on real comments

[中文公式與逐步計算](REPORT.md) · [Chrome 實測與模型比較](../output/pdf/friends-chrome-demo.pdf)

**How well can conventional text classifiers detect indirect spoilers, and does episode context help?** Compare the [results](results.md) across three different tasks. No authored or generated test sentences enter this experiment.

- On 29 indirect Friends references versus 223 controls, the extension achieved ROC-AUC 0.694 and F1 0.286. The strongest of the four conventional baselines here was Bernoulli NB (0.611 and 0.230). The previous local scorer ranked indirect references better (0.722 AUC), but flagged 10 of 29 at its original threshold. The new scorer flags 18 of 29 and almost twice as many controls. This is one exploratory case.
- Across seven held-out shows, the extension flags fewer untagged comments than logistic regression (19.0% vs 26.9%) and misses more tagged ones (41.2% vs 33.6%). The small average AUC and F1 gains have show-bootstrap intervals spanning zero. This test measures author tagging behavior. It cannot establish implicit-spoiler performance.
- On summary sentences, the extension is much better at separating future plot from watched plot. Text classifiers never receive the viewer cutoff, so the same text has the same score at every cutoff. This advantage tests the value of progress information, not the superiority of one learning algorithm.

## What changed between versions?

The [Friends comparison](results.md#separating-catalog-coverage-from-the-model-change) includes the original v2 from commit `4fb2ebd`, a counterfactual v2 with the current catalog, and the previous v3. The two v2 rows use identical language weights and the original branch-specific thresholds. The published v2 and the shipped v3 share all 3,820 term weights. [features.cjs](features.cjs) reuses this vocabulary and the original v2 coefficients. Rebuilding the fallback on changed Reddit data would also change these historical controls.

Let $T$ be the mean known word log ratio, $F$ the unshrunk future-to-past log ratio, and $p=\sigma(-0.8626+4.7379T)$. Without a Friends catalog v2 tests $p>0.2448$. With a catalog it tests $p\cdot\sigma(-0.049+2.8243F)>0.1283$. [v3](https://github.com/Jsct2/SG/tree/v4-final/research/real/README.md#model) shrinks $F$ and adds the difference in sentence matches. v4 keeps separate future and past features, learns a new text score and applies a learned timing correction.

At the respective thresholds v4 finds 51 of 67 later references, five more than catalog-enabled v2. Its 79 false positives exceed that control’s 60. Overall AUC increases from 0.761 to 0.776, but F1 falls from 0.532 to 0.518 and indirect AUC from 0.720 to 0.694. The original v2 comparison includes the effect of adding a catalog. These controls do not isolate a change in model architecture at a fixed false-positive rate.

## Reproduce

> **v5 note.** The v5 catalog keeps only the focus shows (Attack on Titan, Demon Slayer, My Hero Academia,
> Breaking Bad, Friends), but this experiment trains on the ten-show [v4 snapshot](v4/README.md). Until the
> model is retrained on [data/shows](../data/README.md), rerun the commands below from tag `v4-final`
> (`git checkout v4-final`). The checked-in weights and the Friends replay are unaffected.

The browser uses the checked-in weights. It requires no Python runtime or online prediction service. For a quick Friends replay, install the browser dependencies from the [project README](../README.md) and run

```sh
npm run test:friends
```

For the full comparison, run from the repository root. The [included snapshot](v4/README.md) and episode catalog are sufficient to train v4 and evaluate every row in this report without fetching Reddit again. The tested stack used Python 3.14 and Node 26. Dependencies for training only are pinned below.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r model/requirements.txt
.venv/bin/python model/experiment.py --friends --export
npm run test:unit
npm run test:friends
```

Without `--friends`, training and the seven outer folds run without any Friends comments. Without `--export`, the model and report go to ignored files under `model/output/` only. With both flags the script updates [the model](../extension/transfer_model.js) and [the report](results.md). Changing the archived training comments may change scores. The separate Friends sample verifies content digests and fails on missing or edited comments. Browser tests compare JS with the Python predictions when available.

## Data and splits

1. **R, Reddit.** Use the [existing 364-thread crawl](https://github.com/Jsct2/SG/tree/v4-final/research/real/dataset.md) with 266,189 comments. The [builder](https://github.com/Jsct2/SG/tree/v4-final/research/real/build_dataset.py) takes 5–60-word spoiler-tagged spans and length-matched untagged comments in roughly a 1:3 ratio. The thread episode stands in for viewer progress. Remove every copy of repeated normalized passages and episodes with no later catalog entry. This leaves 6,548 passages from 10 shows. Text length and word choice can still differ between spans and whole comments. Neither tagging nor lack of tagging establishes ground truth. Precision on this enriched sample need not hold on a live feed.
2. **P, plot timing.** Use up to four summary sentences per episode at 25%, 50% and 75% of each series. Label the sentence by whether its source episode is beyond the cutoff. Remove its episode from term counts and sentence matches while keeping the original length denominators, following the [previous protocol](../real/README.md). The 6,546 pairs include repeated sentences at different cutoffs.
3. **Cross-show comparison.** Hold out each show with 30 or more tagged passages. Only the other shows supply learned coefficients, vocabulary, IDF and cutoffs. A held-out show's public summaries are available for retrieval, as in the extension. On each training split, refit models in three inner folds grouped by show, then maximize pooled Reddit F1 on their out-of-fold scores. Apply that cutoff unchanged to R and P. Report equal-weight means by show. All seven eligible shows are anime. Development included comparisons of features and model variants on these same folds, so the bootstrap intervals are descriptive. Folds share training data.
4. **Friends.** Fit the exported model and threshold on the ten development shows. Friends supplied no training examples, auxiliary sentences or cutoff calibration. The catalog contains all [236 episode numbers](https://en.wikipedia.org/wiki/List_of_Friends_episodes). Ten shared two-part summaries were divided at approximate sentence boundaries. Source pages and revision IDs appear in the [Wikipedia source file](https://github.com/Jsct2/SG/tree/v4-final/sources/wikipedia_episode_summaries.json).

### Friends annotation protocol

The [archive client](https://github.com/Jsct2/SG/tree/v4-final/scripts/fetch_friends.py) retrieved 717 nonremoved comments without usernames from four public r/howyoudoin discussions. We used the first 200 eligible comments per thread in archive order, with 45–260 characters before cleaning, excluding raw text containing `http` or starting with a quote marker. This yielded 200 comments about [skipped episodes](https://www.reddit.com/r/howyoudoin/comments/1ec0mbi/), 81 about [memorable lines](https://www.reddit.com/r/howyoudoin/comments/14gpgny/), 16 on [favorite first-season episodes](https://www.reddit.com/r/howyoudoin/comments/1l8l3sp/) and 15 from [a season-one discussion](https://www.reddit.com/r/howyoudoin/comments/o5ibyt/). The tracked [annotation file](friends.csv) contains IDs, hashes and labels. The [snapshot](../data/v4/friends.json) contains those 312 comments keyed by thread and comment ID. The full crawl stays local.

One AI annotator labeled each comment before scoring, assuming the viewer has finished S1E24. **Explicit** means the comment states a subsequent event. **Implicit** means a reader could infer a later development or scene from an allusion, reaction, relationship or quote. **Safe** covers discussion of watched events, general opinions and quotes without an identifiable later development. **Unclear** covers uncertain references or missing context. The last group is excluded. These judgments are subjective and unverified by humans. Topic and thread imbalance, replies to each other, and a single early cutoff limit generalization. A stronger follow-up would use multiple shows and cutoffs, two independent annotators and agreement reporting.

## What the browser runs

All eight new conditions use the same tokenizer, sublinear TF-IDF and L2-normalized word unigrams and bigrams where applicable. The four conventional scikit-learn baselines use up to 25,000 terms. Compact text and the three progress-aware variants require document frequency of at least five. The exported model has 6,332 lexical features. Logistic regression and linear SVM use C = 1. The two Naive Bayes variants use add-one smoothing.

The seven timeline features from [SpoilerCore](../extension/spoiler_core.js) are the smoothed future-to-past term log ratio scaled by n/(n+4), best future and past sentence similarity, two log(1+count) features for new and previously seen nearby pairs, and two fractions of content words new or already seen. Only indexed words and pairs contribute to the numerators. The ablations compare training on R alone with joint training on R and P (weight 0.1 per P row).

The deployed model combines three logistic fits. The first estimates a Reddit tag margin m from text and timeline. The second estimates the probability q of future plot from the seven timeline features on P. The third estimates a weight g for how closely the passage resembles P instead of R, from the sums of past and future similarity, log pair counts and word fractions. The score is

```math
\begin{aligned}
m &= \beta_0 + w^\top x + \beta^\top z, & q &= \sigma(\alpha_0 + \alpha^\top z),\\
g &= \sigma(\gamma_0 + \gamma^\top o), & s &= \sigma(m + g\ln q).
\end{aligned}
```

Here $x$ is the normalized TF-IDF vector, $z$ contains the seven features in the order above, and $o=(z_2+z_3,z_4+z_5,z_6+z_7)$ uses one-based indices. The gate multiplies the initial odds by $q^g$, a factor between zero and one. The final score is a ranking signal. It has no calibration guarantee on live Reddit traffic.

The extension uses this model because the R-only variant wrongly masked 58.3% of watched plot, compared with 30.5% here. It sacrifices some Reddit recall. Exploratory trials with character features, auxiliary fan-comment counts and alternate combinations informed development. The exported scorer only needs the episode catalog and weights.

The scan abstains after the finale or without lexical or timeline evidence. For known shows it flags scores above 0.238831. For unknown shows it keeps the previous text-only fallback. The score tables precede DOM filtering. The browser also checks block size and accepts short captions and comments with at least five tokens in supported containers. On the 290-comment replay it skipped one short false positive, masking 78 of 223 controls.

The browser test uses a selected [real indirect reference](https://www.reddit.com/r/howyoudoin/comments/14gpgny/comment/jp72pz9/) to demonstrate S4E11 → S4E12 with a placeholder image. This is a functional example selected after evaluation. The image is covered through accompanying text or alt text. The model never inspects pixels.
