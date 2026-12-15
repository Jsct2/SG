# RQ1: conventional classifiers on the implicit-spoiler test set

Test set: `rq1_synthetic_test.csv`, 72 rows (24 spoiler, 48 non-spoiler). Spoiler is the positive class.

**IMDb conditions skipped:** `data/archive/IMDB_reviews.json` was not found. Only the Reddit-only condition was run.

## Data

- IMDb: not available in this run.
- Reddit: 160 comments from 8 shows, re-labeled for spoilers by one AI annotator (57 spoiler, 103 non-spoiler). Not yet checked by a second annotator.
- Label check: the new spoiler label equals the inverse of the original Reddit relevance label for 82% of rows (relevance 0: 54/80 spoiler; relevance 1: 3/80 spoiler). Because sampling was stratified on that label, it also fixed the class balance.
- The combined conditions use the union of each source's top terms as vocabulary, so Reddit terms are not crowded out by IMDb. The `Reddit xk` condition repeats each Reddit row k times so Reddit carries about as much weight as IMDb.

## Method

- Features: lowercase unigrams and bigrams including punctuation and emoji, sublinear TF-IDF, L2-normalised.
- Score: the model's log-odds (or margin) for spoiler. ROC-AUC and PR-AUC use this score and need no threshold.
- 95% intervals: 2000 bootstrap resamples of the test set.
- Default rule: spoiler when score > 0 (the first report's rule).
- Tuned rule: threshold that maximises F1 on 5-fold out-of-fold training scores (Reddit rows when Reddit is in the training data). The test set is never used for tuning.
- In-domain AUC: the same out-of-fold scores, per source. It shows whether a model works on data like its training data.

## Results

Trivial baselines: all non-spoiler: accuracy 0.667, F1 0.000. All spoiler: accuracy 0.333, F1 0.500. Random scores: ROC-AUC 0.50, PR-AUC 0.33.

| Training data | Model | Train N | Test ROC-AUC [95% CI] | Test PR-AUC [95% CI] | Default rule P / R / F1 (TN/FP/FN/TP) | Tuned rule P / R / F1 (TN/FP/FN/TP) | In-domain CV AUC |
|---|---|---:|---|---|---|---|---|
| Reddit only | Multinomial NB | 160 | 0.747 [0.61, 0.86] | 0.642 [0.46, 0.81] | 0.00 / 0.00 / 0.00 (48/0/24/0) | 0.58 / 0.75 / 0.65 (35/13/6/18) | reddit 0.63 |
| Reddit only | Bernoulli NB | 160 | 0.782 [0.66, 0.89] | 0.647 [0.44, 0.84] | 0.00 / 0.00 / 0.00 (48/0/24/0) | 0.33 / 1.00 / 0.50 (0/48/0/24) | reddit 0.61 |
| Reddit only | Logistic Regression (SGD) | 160 | 0.796 [0.68, 0.90] | 0.657 [0.46, 0.86] | 0.00 / 0.00 / 0.00 (48/0/24/0) | 0.38 / 1.00 / 0.55 (9/39/0/24) | reddit 0.60 |
| Reddit only | Linear SVM (hinge SGD) | 160 | 0.793 [0.67, 0.90] | 0.689 [0.49, 0.86] | 0.00 / 0.00 / 0.00 (48/0/24/0) | 0.50 / 0.79 / 0.61 (29/19/5/19) | reddit 0.63 |

Mean share of each test row's unique tokens found in the vocabulary: Reddit only 45.0%.

## By challenge type (tuned rule, Logistic Regression)

Spoiler rows: share flagged (recall, higher is better). Non-spoiler rows: share flagged (false-positive rate, lower is better).

| Challenge type | Label | N | Reddit only |
|---|---|---:|---:|
| emoji_indirect | spoiler | 5 | 5/5 |
| indirect_reference | spoiler | 9 | 9/9 |
| nickname_emoji | spoiler | 2 | 2/2 |
| nickname_indirect | spoiler | 7 | 7/7 |
| quote_indirect | spoiler | 1 | 1/1 |
| alias_decoy | safe | 3 | 2/3 |
| character_mention | safe | 17 | 16/17 |
| emoji_decoy | safe | 7 | 7/7 |
| hard_negative | safe | 4 | 4/4 |
| nickname_emoji | safe | 5 | 5/5 |
| nickname_indirect | safe | 1 | 1/1 |
| speculation | safe | 11 | 4/11 |

## Limits

- The test set is simulated: short, assistant-written sentences. It does not estimate performance on real Reddit comments.
- Every spoiler in the test set is implicit, so the test cannot show whether implicit spoilers are harder than explicit ones. Add explicit spoilers as a control.
- With 24 spoiler rows, intervals are wide: differences of one or two hits between conditions are not meaningful.
- Reddit labels come from one AI annotator and closely follow the original relevance label; two human annotators should check a sample and report agreement (Cohen's kappa).
- Test shows only partly overlap the Reddit training shows. A real test set should be split by show.
