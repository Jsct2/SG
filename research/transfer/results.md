# Real comments and viewing progress (v4)

[中文報告與數學推導](../REPORT.md) · [Chrome 實測與模型比較](../../output/pdf/friends-chrome-demo.pdf)

These results use the [included data](../../data/v4/README.md). Five passages had account mentions replaced before rerunning the comparisons.

For a recognized show the extension uses $s=\sigma(m+g\log q)$. The Reddit classifier supplies the margin $m$, the timing model estimates future plot $q$, and summary overlap controls the gate $g$. The correction can only reduce the margin.

After removing repeats and threads without a later episode, the training pool has 6,548 Reddit passages (1,631 tagged) from 10 shows. The auxiliary task uses 6,546 summary–cutoff pairs. New thresholds maximize F1 on inner out-of-show Reddit predictions. AP means average precision. See [protocol and limitations](README.md).

## Reddit spoiler tags

Unweighted means over 7 held-out shows with at least 30 tagged passages each.

| Model | ROC-AUC | AP | Precision | Recall | F1 | False positive rate |
|---|---:|---:|---:|---:|---:|---:|
| Multinomial NB | 0.683 | 0.446 | 0.347 | 0.681 | 0.458 | 0.433 |
| Bernoulli NB | 0.729 | 0.467 | 0.274 | 0.964 | 0.426 | 0.854 |
| Logistic regression | 0.765 | 0.567 | 0.453 | 0.664 | 0.538 | 0.269 |
| Linear SVM | 0.742 | 0.525 | 0.411 | 0.691 | 0.514 | 0.333 |
| Compact text | 0.764 | 0.567 | 0.452 | 0.666 | 0.537 | 0.272 |
| Joint training | 0.778 | 0.599 | 0.517 | 0.605 | 0.550 | 0.196 |
| Text + timeline | 0.782 | 0.603 | 0.515 | 0.628 | 0.561 | 0.202 |
| Gated timeline (extension) | 0.768 | 0.592 | 0.513 | 0.588 | 0.543 | 0.190 |

## Future versus watched plot

Unweighted means over 7 held-out shows with at least 30 tagged passages each.

| Model | ROC-AUC | AP | Precision | Recall | F1 | False positive rate |
|---|---:|---:|---:|---:|---:|---:|
| Multinomial NB | 0.503 | 0.504 | 0.497 | 0.939 | 0.650 | 0.923 |
| Bernoulli NB | 0.511 | 0.512 | 0.494 | 1.000 | 0.661 | 0.996 |
| Logistic regression | 0.521 | 0.509 | 0.508 | 0.895 | 0.648 | 0.845 |
| Linear SVM | 0.516 | 0.506 | 0.511 | 0.807 | 0.624 | 0.756 |
| Compact text | 0.526 | 0.517 | 0.515 | 0.869 | 0.645 | 0.802 |
| Joint training | 0.807 | 0.809 | 0.621 | 0.862 | 0.718 | 0.519 |
| Text + timeline | 0.786 | 0.788 | 0.596 | 0.878 | 0.708 | 0.583 |
| Gated timeline (extension) | 0.825 | 0.822 | 0.716 | 0.784 | 0.747 | 0.305 |

## Per-show Reddit results

| Test show | Tagged / total | Text LR AUC | Gated AUC | Text LR F1 | Gated F1 |
|---|---:|---:|---:|---:|---:|
| attack_on_titan | 257 / 1058 | 0.746 | 0.767 | 0.506 | 0.545 |
| demon_slayer_kimetsu_no_yaiba | 190 / 763 | 0.776 | 0.768 | 0.536 | 0.553 |
| dr_stone | 132 / 530 | 0.767 | 0.780 | 0.555 | 0.542 |
| kaguya_sama_love_is_war | 244 / 951 | 0.794 | 0.772 | 0.565 | 0.568 |
| mob_psycho_100 | 68 / 260 | 0.783 | 0.781 | 0.586 | 0.556 |
| my_hero_academia | 545 / 2200 | 0.759 | 0.804 | 0.518 | 0.575 |
| spy_x_family | 147 / 600 | 0.727 | 0.703 | 0.497 | 0.460 |

Paired differences from logistic regression with descriptive 95% show-bootstrap intervals (10,000 draws)

- ROC-AUC +0.003 [-0.013, +0.021]
- AP +0.026 [-0.004, +0.055]
- F1 +0.005 [-0.018, +0.030]

## Friends after season one

One AI annotator assigned the labels before scoring. All models use the same comments, with the same 223 controls for both subtypes. The 22 unclear comments are excluded. These are exploratory results.

### All 67 later plot references

| Model | ROC-AUC | AP | Precision | Recall | F1 | False positive rate |
|---|---:|---:|---:|---:|---:|---:|
| Multinomial NB | 0.562 | 0.280 | 0.284 | 0.284 | 0.284 | 0.215 |
| Bernoulli NB | 0.693 | 0.443 | 0.298 | 0.791 | 0.433 | 0.561 |
| Logistic regression | 0.693 | 0.393 | 0.449 | 0.328 | 0.379 | 0.121 |
| Linear SVM | 0.667 | 0.368 | 0.382 | 0.313 | 0.344 | 0.152 |
| Compact text | 0.689 | 0.382 | 0.419 | 0.269 | 0.327 | 0.112 |
| Joint training | 0.792 | 0.530 | 0.419 | 0.731 | 0.533 | 0.305 |
| Text + timeline | 0.779 | 0.507 | 0.435 | 0.746 | 0.549 | 0.291 |
| Gated timeline (extension) | 0.776 | 0.497 | 0.392 | 0.761 | 0.518 | 0.354 |
| v2 without Friends catalog | 0.686 | 0.350 | 0.360 | 0.269 | 0.308 | 0.143 |
| v2 with Friends catalog | 0.761 | 0.421 | 0.434 | 0.687 | 0.532 | 0.269 |
| Previous local model (v3) | 0.759 | 0.412 | 0.436 | 0.507 | 0.469 | 0.197 |

### 29 indirect references

| Model | ROC-AUC | AP | Precision | Recall | F1 | False positive rate |
|---|---:|---:|---:|---:|---:|---:|
| Multinomial NB | 0.506 | 0.124 | 0.111 | 0.207 | 0.145 | 0.215 |
| Bernoulli NB | 0.611 | 0.181 | 0.138 | 0.690 | 0.230 | 0.561 |
| Logistic regression | 0.605 | 0.167 | 0.182 | 0.207 | 0.194 | 0.121 |
| Linear SVM | 0.561 | 0.135 | 0.081 | 0.103 | 0.091 | 0.152 |
| Compact text | 0.605 | 0.168 | 0.167 | 0.172 | 0.169 | 0.112 |
| Joint training | 0.707 | 0.214 | 0.190 | 0.552 | 0.283 | 0.305 |
| Text + timeline | 0.690 | 0.204 | 0.207 | 0.586 | 0.306 | 0.291 |
| Gated timeline (extension) | 0.694 | 0.197 | 0.186 | 0.621 | 0.286 | 0.354 |
| v2 without Friends catalog | 0.647 | 0.172 | 0.179 | 0.241 | 0.206 | 0.143 |
| v2 with Friends catalog | 0.720 | 0.198 | 0.200 | 0.517 | 0.288 | 0.269 |
| Previous local model (v3) | 0.722 | 0.194 | 0.185 | 0.345 | 0.241 | 0.197 |

### 38 explicit references

| Model | ROC-AUC | AP | Precision | Recall | F1 | False positive rate |
|---|---:|---:|---:|---:|---:|---:|
| Multinomial NB | 0.605 | 0.215 | 0.213 | 0.342 | 0.263 | 0.215 |
| Bernoulli NB | 0.756 | 0.414 | 0.209 | 0.868 | 0.337 | 0.561 |
| Logistic regression | 0.759 | 0.341 | 0.372 | 0.421 | 0.395 | 0.121 |
| Linear SVM | 0.748 | 0.343 | 0.346 | 0.474 | 0.400 | 0.152 |
| Compact text | 0.753 | 0.321 | 0.342 | 0.342 | 0.342 | 0.112 |
| Joint training | 0.856 | 0.523 | 0.327 | 0.868 | 0.475 | 0.305 |
| Text + timeline | 0.846 | 0.494 | 0.337 | 0.868 | 0.485 | 0.291 |
| Gated timeline (extension) | 0.838 | 0.483 | 0.295 | 0.868 | 0.440 | 0.354 |
| v2 without Friends catalog | 0.715 | 0.264 | 0.256 | 0.289 | 0.272 | 0.143 |
| v2 with Friends catalog | 0.793 | 0.348 | 0.341 | 0.816 | 0.481 | 0.269 |
| Previous local model (v3) | 0.787 | 0.337 | 0.353 | 0.632 | 0.453 | 0.197 |

### Separating catalog coverage from the model change

The original v2 (4fb2ebd) had no Friends catalog. The second v2 run adds the same 236 episodes and aliases as v4, activating v2’s progress rule. Each model keeps its own threshold. These are scoring decisions before browser filtering.

| Label | v2 text only | v2 with catalog | v3 | v4 | Total |
|---|---:|---:|---:|---:|---:|
| implicit | 7 | 15 | 10 | 18 | 29 |
| explicit | 11 | 31 | 24 | 33 | 38 |
| safe | 32 | 60 | 44 | 79 | 223 |

Final model threshold 0.238831 using 6,332 lexical features. These are scorer results before the browser skips very short blocks.
