# Real Reddit spoiler dataset

Built by `research/real/build_dataset.py` from episode-discussion threads crawled by `scripts/crawl_reddit.py`. Full threads stay in `data/reddit/`. See [thread IDs](threads.json) and the [curated v4 inputs](../../data/v4/README.md).

Passages are 5–60 words. Safe passages are length-matched to spoiler passages, 3 per spoiler.

| Show | threads | comments | comments with spoiler markup | spoiler passages | safe passages (all) | safe passages (kept) | fan-text comments |
|---|---:|---:|---:|---:|---:|---:|---:|
| arcane | 9 | 4,120 | 24 | 17 | 1,541 | 51 | 1,997 |
| attack_on_titan | 50 | 44,106 | 391 | 267 | 17,126 | 801 | 20,433 |
| better_call_saul | 20 | 10,890 | 8 | 10 | 4,379 | 30 | 5,030 |
| demon_slayer_kimetsu_no_yaiba | 44 | 30,859 | 240 | 192 | 12,429 | 576 | 14,663 |
| dr_stone | 35 | 24,420 | 177 | 138 | 9,435 | 414 | 11,599 |
| kaguya_sama_love_is_war | 19 | 15,749 | 353 | 254 | 6,160 | 762 | 7,221 |
| mob_psycho_100 | 25 | 16,741 | 102 | 68 | 6,492 | 204 | 7,903 |
| my_hero_academia | 101 | 70,794 | 762 | 553 | 27,687 | 1,659 | 33,360 |
| spy_x_family | 27 | 19,326 | 198 | 153 | 7,904 | 459 | 9,082 |
| stranger_things | 34 | 29,184 | 29 | 22 | 11,829 | 66 | 13,787 |
| **total** | **364** | **266,189** | **2,284** | **1,674** | **104,982** | **5,022** | **125,075** |
