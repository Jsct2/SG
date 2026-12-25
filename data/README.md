# Dataset

Built by `python3 pipeline/run.py --offline` (see [pipeline/README.md](../pipeline/README.md)); do not edit by hand.
Contains real Reddit discussion: expect spoilers.

```
data/
  MANIFEST.json                 counts, per-show folder hashes, sources, skipped rows
  shows/
    attack_on_titan/            training show
    demon_slayer_kimetsu_no_yaiba/
    my_hero_academia/
      training_dataset/1.txt …  one Reddit passage per file
      training.txt              line "1 <doc ids>" = spoiler-tagged, line "0 <doc ids>" = safe
      training_index.txt        doc_id  episode  source_comment
      dictionary.txt            t_index  term  df
      summaries/1.txt …         Wikipedia summary of each episode
      summaries.txt             episode  season  episode_in_season  revision_id  title
    breaking_bad/               catalog only (summaries for the extension and the live Reddit demo)
      summaries/ summaries.txt
    friends/                    test only
      testing_dataset/1.txt …   312 labelled comments, byte for byte
      testing.txt               lines "safe …", "explicit …", "implicit …", "unclear …"
      testing_index.txt         doc_id  thread  comment_id
      summaries/ summaries.txt
```

| Show | Role | Episodes | Documents | Tagged (1) | Safe (0) | Dictionary terms |
|---|---|---:|---:|---:|---:|---:|
| Attack on Titan | train | 94 | 1,058 | 257 | 801 | 18,663 |
| Demon Slayer | train | 63 | 763 | 190 | 573 | 15,501 |
| My Hero Academia | train | 159 | 2,204 | 545 | 1,659 | 34,990 |
| Breaking Bad | catalog | 62 | | | | |
| Friends | test | 236 | 312 | | | |

- **Labels** come from the commenters (distant supervision): text they hid with `>!…!<` or r/anime's
  `[label](/s "…")` is 1; untagged comments, length-matched 3 per spoiler, are 0. Safe can still spoil.
- **episode** in `training_index.txt` is the thread's episode. It stands in for the reader's progress τ.
- **dictionary.txt** lists every unigram and bigram of the show's training documents, tokenized exactly
  as the model does (`SpoilerCore.lexicalTokens`), with its document frequency. Shows share no documents,
  so adding df across shows gives the exact df over any set of shows. The model keeps terms with df ≥ 5
  over its training shows: all three shows give 4,095 terms.
- **Friends** has no dictionary or training data: it is never used for training, vocabulary, thresholds
  or design choices. Labels and hashes are in [sources/friends_labels.csv](../sources/friends_labels.csv);
  the test assumes the reader has watched to S1E24.
- Usernames are removed and u/ mentions are replaced by `u/anon<hash>`.
- Summaries: English Wikipedia at the revisions in `summaries.txt`, CC BY-SA 4.0.
