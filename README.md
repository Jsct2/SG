# SpoilerGuard｜依觀看進度遮蔽劇透

SpoilerGuard 是一款瀏覽器擴充功能。它會依照你的觀看進度，比對網頁文字與各集劇情摘要，遮蔽可能透露後續劇情的內容。評分在瀏覽器內完成，觀看進度儲存在本機。

**v4 進度模型**　[Chrome 截圖與模型比較（中文 PDF）](output/pdf/friends-chrome-demo.pdf) · [評分公式與案例推導](research/REPORT.md) · [完整實驗結果](research/transfer/results.md)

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

[實驗資料](data/v4/README.md)已隨專案提供。完成下方的 Playwright 安裝後，執行下列指令即可離線回放，不需要重新爬取 Reddit。

```sh
npm run test:friends
```

[真實留言實驗](research/transfer/results.md)比較四種傳統分類器與新版模型。Friends 的留言未參與訓練或門檻選擇。以看完第一季為準，單一 AI 標註者判讀了 312 則留言，排除 22 則不明確的留言。瀏覽器實測遮住 18/29 則間接劇透與 33/38 則直接劇透，也誤遮 78/223 則安全留言。這是單一作品的初步結果。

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
- **遮蔽分數**。辨識出作品後，模型結合 TF-IDF 單詞、雙詞和七項劇情特徵，包含觀看進度前後的摘要句相似度與首次出現的詞對。愈接近劇情摘要的文字，愈重視事件是否已經發生。詞彙與摘要均有證據、目錄仍有後續集數，且分數超過 0.238831 時就會遮蔽。[公式與訓練流程](research/transfer/README.md)
- **無法辨識作品時**。沿用舊版 Reddit 語氣分數，至少找到一個可辨識的詞且分數超過 0.2448 才會遮蔽。

## 專案結構

```text
extension/                     瀏覽器擴充功能，安裝時選取此資料夾
  manifest.json
  spoiler_core.js              擴充功能與離線評估共用的劇透評分
  progress_guard.js            掃描頁面、估計進度、遮蔽內容與顯示通知
  popup.*                      選擇作品與設定觀看進度
  background.js                提供集數目錄
  episode_catalog.json         產生的集數摘要、每季集數與角色暱稱
  transfer_model.js            已知作品使用的新版模型，由 research/transfer/experiment.py 產生
  spoiler_model.js             未知作品使用的舊版模型，由 research/real/experiment.mjs 產生
  model.js                     舊版 IMDb 備援分類器，僅在缺少 spoiler_model.js 時使用
scripts/                       下載資料與重建產生檔
sources/                       納入 Git 的集數目錄來源
  wikipedia_episode_summaries.json   英文維基百科集數摘要，CC BY-SA 4.0
  aliases.json                 各作品的角色暱稱
research/                      研究報告、評估程式與實驗結果
tests/                         評分單元測試、離線及即時 Reddit 瀏覽器測試
data/v4/                       v4 可重現樣本，含 Reddit 段落與 Friends 留言
```

## 研究與評估

新版實驗使用 Python、scikit-learn 與 Node.js。環境版本與重現指令見[研究流程](research/transfer/README.md)。若要執行 Playwright 瀏覽器測試，請使用 Node.js 20 以上版本。

- [研究報告](research/REPORT.md)整理模型、符號、校準方式與實驗結果。
- **RQ1 真實資料版**。執行 `python3 research/transfer/experiment.py --friends --export` 比較樸素貝氏、邏輯迴歸、線性 SVM 與進度模型。以 7 部作品輪流作為測試集，另以 Friends 檢查隱含及直接劇透。詳見[結果](research/transfer/results.md)。
- **舊版合成句測試**。保留 [rq1_results.md](research/rq1/rq1_results.md) 供歷史比較。新版訓練及評估都不使用合成句。
- **觀看進度評估**。執行 `node research/progress/evaluate.mjs` 比較新版與 0.2.0 版的評分方式。方法說明與結果位於 [research/progress](research/progress/)。
- **舊版 Reddit 兩因子模型**。依序執行 `python3 scripts/crawl_reddit.py`、`python3 research/real/build_dataset.py` 和 `node research/real/experiment.mjs`。結果輸出至 [results.md](research/real/results.md)，模型權重寫入 `extension/spoiler_model.js`。

## 重建集數目錄與備援分類器

```sh
python3 scripts/fetch_wikipedia_summaries.py   # 選用，透過網路更新維基百科摘要
python3 scripts/build_catalog.py               # 合併 Reddit、維基百科摘要與角色暱稱
python3 scripts/train_classifier.py            # 使用 IMDb 資料集重建備援分類器
```

若 `data/archive (1)/matching/handlabeled_only/summaries.json` 存在，`build_catalog.py` 會讀取其中的 Reddit 摘要。缺少原始資料時，程式會沿用集數目錄中已有的 Reddit 摘要。

### 原始資料集

`data/v4/` 包含 6,696 段候選訓練文字和 312 則已標註的 Friends 留言。完整爬取檔、原始評論庫和暫存結果未納入 Git。重建 v4 只需要專案中的檔案。下列本機資料供重新爬取或早期實驗使用。

- `data/archive/IMDB_reviews.json` 存放 IMDb 劇透評論，供備援分類器與 RQ1 的 IMDb 實驗使用。
- `data/archive (1)/` 存放 Reddit 各集討論資料集，包含集數摘要和人工標註留言。
- `data/reddit/` 存放 `scripts/crawl_reddit.py` 擷取的討論串留言。

## 目前限制

- 集數目錄目前涵蓋 14 部作品。當段落與摘要很少使用相同詞彙時，改寫或暗示劇情的內容較難辨識。
- 在摘要句測試中，新版遮住 78.4% 的後續劇情，也誤遮 30.5% 的已看劇情。Reddit 標記有雜訊，測試作品以動畫為主。詳見[評估結果](research/transfer/results.md)。
- 遮蔽單位為整則留言或整個段落。
- 進度估計與劇透分數僅供參考。
