SpoilerGuard 0.6.0 · 2026-12-20

Project
https://github.com/Jsct2/SG
This isolated research experiment reuses the catalog and baseline scorer from
the unmodified 0.5.0 main branch at a827a1c. No extension is installed or changed.
New components include the offline scoring code, trained weights, audit labels
and evaluation tools. The original catalog is loaded from the host project.

Research dataset
Ryan Tran, Canwen Xu and Julian McAuley (2023).
Spoiler Detection as Semantic Text Matching, EMNLP 2023.
https://aclanthology.org/2023.emnlp-main.373/
https://huggingface.co/datasets/bobotran/spoiler-matching
https://www.kaggle.com/datasets/bobotran/spoiler-matching
The authors' dataset card lists CC BY-SA 3.0.
https://creativecommons.org/licenses/by-sa/3.0/
The aggregate fan term and event indexes and derived dataset annotations
use that license. The filtering data were regrouped, deduplicated and
aggregated. Relevance labels trained the word projections, ranker and
discussion model. The new audit labels are single-model judgments by an AI.
The inherited catalog also contains summaries from the original project.

Wikipedia
English Wikipedia contributors, CC BY-SA 4.0.
https://creativecommons.org/licenses/by-sa/4.0/
The inherited catalog merges English Wikipedia text from individual season
articles with other episode descriptions. Article URLs and revision IDs
appear below and in sources/wikipedia_episode_summaries.json.

Word representations
https://huggingface.co/minishlab/potion-base-8M
Stephan Tulkens and Thomas van Dongen (2024), Model2Vec.
https://github.com/MinishLab/model2vec
The English token weights and neighboring terms were derived from the
static embedding table. The original model is not included.

MIT License

Copyright (c) 2024 Thomas van Dongen

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.


Wikipedia revisions

https://en.wikipedia.org/wiki/Breaking_Bad_season_1?oldid=1384375453
https://en.wikipedia.org/wiki/Breaking_Bad_season_2?oldid=1386796319
https://en.wikipedia.org/wiki/Breaking_Bad_season_3?oldid=1384375958
https://en.wikipedia.org/wiki/Breaking_Bad_season_4?oldid=1384375858
https://en.wikipedia.org/wiki/Breaking_Bad_season_5?oldid=1384376106
https://en.wikipedia.org/wiki/Better_Call_Saul_season_1?oldid=1388584361
https://en.wikipedia.org/wiki/Better_Call_Saul_season_2?oldid=1384372839
https://en.wikipedia.org/wiki/Better_Call_Saul_season_3?oldid=1388998744
https://en.wikipedia.org/wiki/Better_Call_Saul_season_4?oldid=1384373205
https://en.wikipedia.org/wiki/Better_Call_Saul_season_5?oldid=1384373308
https://en.wikipedia.org/wiki/Better_Call_Saul_season_6?oldid=1384374826
https://en.wikipedia.org/wiki/Game_of_Thrones_season_1?oldid=1388469121
https://en.wikipedia.org/wiki/Game_of_Thrones_season_2?oldid=1390342226
https://en.wikipedia.org/wiki/Game_of_Thrones_season_3?oldid=1388423807
https://en.wikipedia.org/wiki/Game_of_Thrones_season_4?oldid=1388920716
https://en.wikipedia.org/wiki/Game_of_Thrones_season_5?oldid=1390252949
https://en.wikipedia.org/wiki/Game_of_Thrones_season_6?oldid=1387982304
https://en.wikipedia.org/wiki/Game_of_Thrones_season_7?oldid=1379489855
https://en.wikipedia.org/wiki/Game_of_Thrones_season_8?oldid=1388599099
https://en.wikipedia.org/wiki/Stranger_Things_season_1?oldid=1391309018
https://en.wikipedia.org/wiki/Stranger_Things_season_2?oldid=1390302423
https://en.wikipedia.org/wiki/Stranger_Things_season_3?oldid=1387778938
https://en.wikipedia.org/wiki/Stranger_Things_season_4?oldid=1382900605
https://en.wikipedia.org/wiki/Stranger_Things_season_5?oldid=1389135556
https://en.wikipedia.org/wiki/Attack_on_Titan_season_1?oldid=1386566055
https://en.wikipedia.org/wiki/Attack_on_Titan_season_2?oldid=1386566070
https://en.wikipedia.org/wiki/Attack_on_Titan_season_3?oldid=1386566086
https://en.wikipedia.org/wiki/Attack_on_Titan_season_4?oldid=1390534102
https://en.wikipedia.org/wiki/My_Hero_Academia_season_1?oldid=1391370596
https://en.wikipedia.org/wiki/My_Hero_Academia_season_2?oldid=1356127086
https://en.wikipedia.org/wiki/My_Hero_Academia_season_3?oldid=1377659755
https://en.wikipedia.org/wiki/My_Hero_Academia_season_4?oldid=1373264285
https://en.wikipedia.org/wiki/My_Hero_Academia_season_5?oldid=1379267909
https://en.wikipedia.org/wiki/My_Hero_Academia_season_6?oldid=1389246962
https://en.wikipedia.org/wiki/My_Hero_Academia_season_7?oldid=1375804144
https://en.wikipedia.org/wiki/Demon_Slayer%3A_Kimetsu_no_Yaiba_season_1?oldid=1391048677
https://en.wikipedia.org/wiki/Demon_Slayer%3A_Kimetsu_no_Yaiba_season_2?oldid=1389063226
https://en.wikipedia.org/wiki/Demon_Slayer%3A_Kimetsu_no_Yaiba_season_3?oldid=1391185171
https://en.wikipedia.org/wiki/Demon_Slayer%3A_Kimetsu_no_Yaiba_season_4?oldid=1372512950
https://en.wikipedia.org/wiki/List_of_Mob_Psycho_100_episodes?oldid=1389287512
https://en.wikipedia.org/wiki/Spy_%C3%97_Family_season_1?oldid=1391352822
https://en.wikipedia.org/wiki/Spy_%C3%97_Family_season_2?oldid=1373094164
https://en.wikipedia.org/wiki/Dr._Stone_season_1?oldid=1379114555
https://en.wikipedia.org/wiki/Dr._Stone_season_2?oldid=1371993753
https://en.wikipedia.org/wiki/Kaguya-sama%3A_Love_Is_War_season_1?oldid=1373126096
