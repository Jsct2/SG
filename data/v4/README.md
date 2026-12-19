# v4 實驗資料

這份資料可離線重現 [v4 研究結果](../../research/transfer/results.md) 和 [Chrome 展示](../../output/pdf/friends-chrome-demo.pdf)中的模型分數。瀏覽器擴充功能只會載入模型權重和集數目錄。資料包含真實討論，閱讀前請留意劇透。

| 檔案 | 內容 | 實驗用途 |
|---|---|---|
| [reddit.jsonl](reddit.jsonl) | 10 部作品的 6,696 段文字，每行一筆 JSON | 移除所有重複段落及缺少後續集數的樣本後，保留 6,548 筆，其中 1,631 筆有劇透標記 |
| [friends.json](friends.json) | 4 個討論串的 312 則留言，以討論串 ID 及留言 ID 索引 | 與 [friends.csv](../../research/transfer/friends.csv) 的標籤及內容雜湊配對，排除 22 則不明確案例，剩下 290 則作獨立測試 |
| [集數目錄](../../extension/episode_catalog.json) | 14 部作品共 944 集，含《六人行》全 236 集 | 依訓練作品的摘要建立 6,546 組劇情與進度配對，保留《六人行》供測試時檢索 |

## 欄位與來源

- 訓練資料的 `show` 對應集數目錄中的作品代號，`episode` 為全劇集數，用來近似讀者的觀看進度。`text` 是清理後的片段。`label=1` 表示作者加上劇透標記，`label=0` 表示取自未加標記的留言。後者仍可能透露劇情。
- 《六人行》測試假設已看完 S1E24。標籤由單一 AI 標註者判讀，分為間接、直接、安全及不明確。這些留言沒有用於訓練、建立詞彙表或選擇門檻。
- 原始討論來自公開 Reddit 討論串。詳見 [364 個訓練討論串](../../research/real/threads.json)、[《六人行》來源與標註流程](../../research/transfer/README.md#friends-annotation-protocol)及 [Wikipedia 各季來源](../../sources/wikipedia_episode_summaries.json)。
- 快照不含作者欄位、票數或時間戳。訓練文字中有 5 段提及 Reddit 帳號，已用不同代號代替。公開留言內容和《六人行》來源 ID 仍有可能連回原討論串。完整留言樹、未抽中的留言、舊版粉絲語料與測試快取留在本機。

## 重現

依照 [環境設定](../../research/transfer/README.md#reproduce) 安裝相依套件後，在專案根目錄執行以下指令。訓練產物預設寫入本機，不會覆寫已提交的權重。

```sh
python3 research/transfer/experiment.py --friends
npm test
```

若要從原始封存重新製作資料，依序執行下列指令。公開封存可能變更。產生器會核對樣本數及《六人行》內容雜湊，發布前仍需人工確認差異。

```sh
python3 scripts/crawl_reddit.py
python3 research/real/build_dataset.py
python3 scripts/fetch_friends.py
python3 scripts/prepare_v4_data.py
```
