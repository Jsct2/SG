# SpoilerGuard｜依觀看進度遮蔽劇透

SpoilerGuard 是一款瀏覽器擴充功能。它會依照你的觀看進度，比對網頁文字與各集劇情摘要，遮蔽可能透露後續劇情的內容。評分在瀏覽器內完成，觀看進度儲存在本機。

**v4 進度模型**　[Chrome 截圖與模型比較（中文 PDF）](output/pdf/friends-chrome-demo.pdf) · [評分公式與案例推導](model/REPORT.md) · [完整實驗結果](model/results.md) · [資料集](data/README.md)

已辨識作品使用 v4，將文字與進度的分數依情節發生時間再做調整。以《六人行》第一季結束為準，原版 v2 沒有該劇目錄，偵測到 18/67 則劇透。補上相同目錄後，v2 偵測到 46 則，v4 偵測到 51 則，但安全留言誤判也從 60/223 增至 79/223。這是模型評分結果，實際網頁還會過濾過短的區塊。

## 安裝至 Edge 或 Chrome

1. 開啟 `edge://extensions` 或 `chrome://extensions`。
2. 開啟「開發人員模式」。
3. 選擇「載入解壓縮擴充功能」，並選取本專案的 `extension` 資料夾。
4. 更新程式碼後，在擴充功能頁面按下重新載入，再重新整理要掃描的分頁。

擴充功能會自動掃描 IMDb 和 Reddit。首次辨識到尚未設定的作品時，頁面角落會詢問最後看完的季與集，也可以選擇「尚未開始」或「我不介意劇透」。每部作品的選擇會儲存在本機，後續掃描在背景執行。你可以隨時從擴充功能選單修改設定。若要掃描其他網站，請點選「掃描目前頁面」。被判定含劇透的區塊會以不透明遮罩蓋住文字及區塊內的圖片；點擊遮罩即可顯示內容。

## 《Friends 六人行》真實留言

目錄收錄 10 季共 236 集。開啟 [r/howyoudoin 的指定留言](https://www.reddit.com/r/howyoudoin/comments/14gpgny/comment/jp72pz9/)，在擴充功能選擇 Friends，先儲存 **S4E11**，再改成 **S4E12**。留言的分數會從 0.315 降到 0.152，遮罩自動解除。原貼文的照片屬於另一個區塊，兩次都能看到。

離線展示把同一則真實留言與測試圖片放進同一區塊，確認兩者一起遮蔽和顯示。程式會讀取貼文文字、圖說和圖片的替代文字，無法直接辨識圖片中的劇情。

[測試資料](data/README.md)已隨專案提供。完成下方的 Playwright 安裝後，執行下列指令即可離線回放，不需要重新爬取 Reddit。

```sh
npm run test:friends
```

[真實留言實驗](model/results.md)比較四種傳統分類器與新版模型。Friends 的留言未參與訓練或門檻選擇。以看完第一季為準，單一 AI 標註者判讀了 312 則留言，排除 22 則不明確的留言。瀏覽器實測遮住 18/29 則間接劇透與 33/38 則直接劇透，也誤遮 78/223 則安全留言。這是單一作品的初步結果。

## 在 Reddit 實際展示

這項測試會載入真正的擴充功能，開啟 [r/breakingbad 的《Face Off》討論串](https://www.reddit.com/r/breakingbad/comments/1su6xzo/absolutely_blown_away_by_face_off/)，驗證同一則留言在觀看進度 **τ = 45**（尚未看完該集）時被遮蔽，在 **τ = 46**（已看完該集）時恢復顯示。

使用 Node.js 20 以上版本，首次執行時先安裝測試相依套件與 Chromium：

```sh
npm ci
npx playwright install chromium
```

執行即時測試並開啟報告：

```sh
npm run test:reddit
npm run demo:report
```

報告附有 `reddit-before-face-off` 與 `reddit-after-face-off` 截圖，後者包含劇透。若 Reddit 要求真人驗證，請在測試視窗完成驗證，測試會在討論串載入後繼續。

### 離線測試

```sh
npm test
npm run demo:report
```

`npm test` 會執行評分單元測試、Friends 真實留言回放與離線功能測試。功能測試使用本機的虛構討論串，驗證未看劇情會被遮蔽、點擊遮罩可查看原文、更新觀看進度後同一段文字會顯示，以及新增留言與看完最終集時的掃描行為。也會驗證每部作品的進度詢問、略過保護及重新開啟保護。報告附有 `01-before-episode-3` 與 `02-after-episode-3` 截圖。

- `npm run test:unit` 只執行評分單元測試，無需啟動 Chromium。
- `npm run test:demo` 只執行離線瀏覽器測試。
- `npm run demo:report` 開啟最近一次瀏覽器測試的報告。

## 運作方式

- **辨識作品與集數**。從網址、分頁標題與主標題比對作品名稱、別名及 `S2E5`、`Episode 12` 等集數格式。
- **觀看進度 τ**。以使用者最後確認看完的集數為準。尚未設定時以第 0 集保護；選擇「我不介意劇透」後會停止遮蔽該作品。
- **遮蔽分數**。辨識出作品後，模型結合 TF-IDF 單詞、雙詞和七項劇情特徵，包含觀看進度前後的摘要句相似度與首次出現的詞對。愈接近劇情摘要的文字，愈重視事件是否已經發生。詞彙與摘要均有證據、目錄仍有後續集數，且分數超過 0.238831 時就會遮蔽。[公式與訓練流程](model/README.md)
- **無法辨識作品時**。沿用舊版 Reddit 語氣分數，至少找到一個可辨識的詞且分數超過 0.2448 才會遮蔽。

## 專案結構

```text
extension/                     瀏覽器擴充功能，安裝時選取此資料夾
  manifest.json
  spoiler_core.js     progress-aware scoring, shared with the offline evaluation
  progress_core.js    which episode to protect from (viewer progress), shared with the tests
  progress_guard.js   page scanning, masking, alert
  popup.*             choose a show and set your progress
  background.js       serves the episode catalog
  episode_catalog.json  generated: episode text, season lengths, nicknames
  spoiler_model.js    generated: decision rule weights (research/real/experiment.mjs)
  model.js            generated: old IMDb classifier, used only if spoiler_model.js is missing
scripts/              build the generated files
  fetch_wikipedia_summaries.py   -> sources/wikipedia_episode_summaries.json
  build_catalog.py               -> extension/episode_catalog.json
  crawl_reddit.py, arctic_shift.py  -> data/reddit/ (Reddit episode-discussion threads, network)
  train_classifier.py            -> extension/model.js (needs the IMDb dataset)
sources/              inputs to the catalog that are kept in git
  wikipedia_episode_summaries.json   CC BY-SA 4.0, from English Wikipedia
  aliases.json                       fan nicknames per show
research/
  rq1/                RQ1: can conventional classifiers detect implicit spoilers?
  progress/           progress-aware scoring: method notes, offline evaluation, results
  real/               real Reddit data: dataset, experiments, the shipped model
tests/                unit tests (node --test) and an end-to-end browser test (tests/e2e/)
data/                 raw datasets (not in git; see below)
```

## 資料集

1. Open `edge://extensions` (or `chrome://extensions`).
2. Turn on Developer mode.
3. Choose **Load unpacked** and select the `extension` folder.
4. After pulling changes, click the extension's reload icon and refresh open pages. You do not need to remove and re-add it.

## How it works

- **Show and episode detection:** from the page URL, title and main heading (`S2E5`, `Episode 12`, show names and aliases).
- **Progress:** the scan masks plot after τ, the episode you set in the popup (or with the alert's 「我看過第 X 集」 button). Without a set episode it uses a cautious estimate from the episode pages you stayed on for 20 seconds (20th percentile of a Bayesian estimate, never above the highest such page); with no evidence at all it protects the whole show. See `extension/progress_core.js`. Up to 0.4.0 the scan used the estimate even after you set an episode, which could put τ far past your progress (episode 7 of Breaking Bad → τ = 37; `research/progress/protection.md`).
- **Decision:** a passage at your progress τ is masked when

  P(spoiler) = σ(a0 + a1·T) × σ(c0 + c1·F + c2·PN) > 0.142   (balanced; strict 0.107, relaxed 0.236)

  - T asks "is it about the story?". It is the mean spoiler weight of the words, learned from 1,674 spoiler-tagged Reddit comments (*revealed*, *died* and *flashback* score high; *beautiful* and *music* score low).
  - F and PN ask "is that story after τ?". F is the mean log ratio of each word's frequency in summaries of later episodes vs. episodes up to τ. PN is the log-odds that the passage's word pairs are new: pairs that no summary sentence up to τ uses together (*bathroom + grass*, i.e. the Leaves of Grass scene, first appears in episode 54 of Breaking Bad). Fan nicknames are expanded first ("chicken man" → Gus Fring).
  - Plot you have already watched has a high T but a low F and PN, so it stays visible. Click a masked passage to reveal it; the label says which later episode it seems to come from and which word pair is new.
  - **遮蔽強度** (sensitivity) in the popup picks the threshold. Measured on shows left out of training: strict masks 67% of spoiler-tagged comments and 41% of already-watched plot sentences, balanced 56% and 33%, relaxed 31% and 16%.
  - The weights and the way they were fitted are in `research/real/README.md`.
- **Pages with no known show:** only the first factor, σ(a0 + a1·T) > 0.245.

Automatic scanning runs on IMDb and Reddit. On other sites, open the popup and choose **掃描目前頁面** (scan this page).

## Tests

```
node --test                                    # unit tests in tests/
node research/progress/protection.mjs          # which episode the scan protects from, 0.4.0 vs now
npm install --no-save playwright && npx playwright install chromium
node tests/e2e/extension.e2e.mjs               # loads extension/ in Chromium and checks the masks on a Reddit-style page
```

The end-to-end test never contacts Reddit: it answers every `https://www.reddit.com/` request with a fixture page (a Breaking Bad episode-7 thread with a reaction, two comments about episode 7 and three about later episodes). Branded Google Chrome 137+ ignores `--load-extension`; use Playwright's Chromium or Chrome for Testing (`SG_CHROME=/path/to/chrome`).

## Research

- `research/rq1/`: classical classifiers (Naive Bayes, logistic regression, linear SVM) on an implicit-spoiler test set. Run `python3 research/rq1/rq1_evaluation.py`; results go to `research/rq1/rq1_results.md`. IMDb conditions run only when the IMDb data is present.
- `research/REPORT.md`: short team report on the method, equations and tuning.
- `research/real/`: the real-data model. Run `python3 scripts/crawl_reddit.py`, `python3 research/real/build_dataset.py`, `node research/real/experiment.mjs`. Results go to `research/real/results.md`; the script also writes `extension/spoiler_model.js`.
- `research/progress/`: offline evaluation of the progress-aware scorer against the 0.2.0 scorer. Run `node research/progress/evaluate.mjs`; results go to `research/progress/results.md`. The README there explains the method and its changes.

Both need only Python 3.9+ (standard library) and Node 18+.

## Rebuild the generated files

```
python3 scripts/fetch_wikipedia_summaries.py   # optional: refresh Wikipedia summaries (network)
python3 scripts/build_catalog.py               # merge Reddit + Wikipedia summaries and nicknames
python3 scripts/train_classifier.py            # fallback classifier; needs the IMDb dataset
```

`data/shows/<作品>/` 採用作業的格式：`training_dataset/` 每個 `.txt` 是一份文件，`training.txt` 每行是類別（1 劇透、0 安全）加文件編號，`dictionary.txt` 是 `t_index term df`，`summaries/` 是各集的維基百科摘要。《六人行》只有 `testing_dataset/` 與 `testing.txt`。欄位說明與筆數見 [data/README.md](data/README.md)，來源與規則見 [pipeline/README.md](pipeline/README.md)。

## 模型與評估

模型實驗使用 Python、scikit-learn 與 Node.js。環境版本與重現指令見 [model/README.md](model/README.md)。若要執行 Playwright 瀏覽器測試，請使用 Node.js 20 以上版本。

- [model/REPORT.md](model/REPORT.md) 整理模型、符號、公式、校準方式與實驗結果。
- 執行 `python3 model/experiment.py --friends --export` 比較樸素貝氏、邏輯迴歸、線性 SVM 與進度模型，以作品輪流作為測試集，另以 Friends 檢查隱含及直接劇透。詳見[結果](model/results.md)。
- 早期實驗（RQ1 合成句、進度模型比較、兩因子模型、IMDb 備援分類器）與舊版爬蟲保留在 [`v4-final` 標籤](https://github.com/Jsct2/SG/tree/v4-final/)。

## 目前限制

- 集數目錄目前涵蓋 5 部作品（3 部訓練、Breaking Bad、《六人行》）。當段落與摘要很少使用相同詞彙時，改寫或暗示劇情的內容較難辨識。
- 在摘要句測試中，新版遮住 78.4% 的後續劇情，也誤遮 30.5% 的已看劇情。Reddit 標記有雜訊，測試作品以動畫為主。詳見[評估結果](model/results.md)。
- 遮蔽單位為整則留言或整個段落。
- 進度估計與劇透分數僅供參考。
