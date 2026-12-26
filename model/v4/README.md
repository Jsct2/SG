# v4 訓練快照

`reddit.jsonl` 是目前擴充功能權重（`extension/transfer_model.js`）的訓練資料：10 部作品的 6,696 段候選文字，每行一筆 JSON（`show`、`episode`、`text`、`label`）。`model/features.cjs` 讀取這個檔案；移除重複段落及缺少後續集數的樣本後保留 6,548 筆，其中 1,631 筆有劇透標記。

《六人行》測試集改由 [data/shows/friends](../../data/shows/friends/) 提供，內容與標籤雜湊見 [sources/friends_labels.csv](../../sources/friends_labels.csv)。

新的資料集在 [data/](../../data/README.md)，由 `pipeline/` 產生。以新資料重新訓練後，這個快照即可移除。原始產生程式保留在 [`v4-final` 標籤](https://github.com/Jsct2/SG/tree/v4-final/)。
