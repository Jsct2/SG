# SpoilerGuard 方法修正報告

本報告說明 `methodology-fixes` 分支的方法與評估修正，重點放在使用的公式與調參方式。完整數據見 `research/rq1/rq1_results.md`、`research/progress/results.md` 與 `research/real/results.md`，都可用一行指令重現（見文末）。

## 摘要

1. **RQ1 的「Reddit-only 抓不到暴雷」是門檻造成的，不是模型沒學到。** 四個模型在預設規則下全部預測不暴雷，但不需門檻的 ROC-AUC 為 0.75–0.80。
2. **進度感知模型改用加法平滑，並修正一個評估洩漏。** 原本的 leave-one-out 會透過語料長度洩漏答案，使舊版評分器看起來比實際好（AUC 0.65 → 0.75）。修正後新版在兩種評估中持平或較佳，誤報率由 23% 降到 10%。
3. **以摘要比對字詞的方法無法偵測隱性劇透。** 在 72 筆隱性劇透測試集上，所有進度模型都接近隨機（AUC 0.42–0.51），角色暱稱字典也沒有幫助；只有 Reddit 分類器有效（0.80）。這是 RQ1/RQ2 的實質結論。
4. **爬取真實資料後的最終模型（第 5 節）。** 從 364 個 Reddit 單集討論串（26.6 萬則留言）以 spoiler 標記作為標籤，訓練「劇透語氣 × 進度之後」的兩因子模型 $`P = \sigma(a_0 + a_1 T)\cdot\sigma(c_0 + c_1 F)`$。在沒看過的作品上，真實留言 AUC 0.72、劇情句 AUC 0.78；已看過的劇情被誤遮比例由 61% 降到 35%。

---

## 1. 進度感知劇透分數

觀眾看到第 $`\tau`$ 集。用第 $`\tau`$ 集以前（含）的集數摘要建立 $`\theta_{\text{past}}`$，之後的集數建立 $`\theta_{\text{future}}`$，兩者都是 unigram 語言模型。

### 1.1 平滑：加法平滑

```math
P(w \mid \theta_D) = \frac{c(w, D) + \alpha}{|D| + \alpha |V|}, \qquad \alpha = 0.5
```

$`c(w,D)`$ 是字 $`w`$ 在集數範圍 $`D`$ 的次數，$`|D|`$ 是總字數，$`|V|`$ 是該作品的詞彙量。

### 1.2 劇透分數：只平均出現過的字

```math
\text{Spoil}(s \mid \tau) = \frac{1}{|s_V|} \sum_{w \in s_V} \log \frac{P(w \mid \theta_{\text{future}})}{P(w \mid \theta_{\text{past}})}
```

$`s_V`$ 是句子 $`s`$ 中有出現在該作品摘要裡的字（去除停用詞）。從未出現的字無法判斷屬於過去或未來，所以不納入平均。

### 1.3 為什麼不用 Dirichlet 平滑與長度修正

原型使用 Dirichlet 平滑：

```math
P(w \mid \theta_D) = \frac{c(w, D) + \mu P(w \mid C)}{|D| + \mu}
```

其中背景分布 $`P(w \mid C)`$ 由**整部作品**估計，也就包含未來集數。只出現在未來的字 $`w`$ 雖然 $`c(w, D_{\text{past}}) = 0`$，在過去模型中仍得到 $`\mu P(w \mid C) / (|D_{\text{past}}| + \mu)`$ 的機率，且這個值隨未來出現次數變大，過去與未來的差異因此被抹平。一側很短時最嚴重：Arcane 只有 9 集，AUC 甚至低於 0.5。

原型的長度修正從每個字減去 $`b = \log \frac{|D_{\text{past}}| + \mu}{|D_{\text{future}}| + \mu}`$。展開後：

```math
\log \frac{P(w \mid \theta_{\text{future}})}{P(w \mid \theta_{\text{past}})} - b
= \log \frac{c(w, D_{\text{future}}) + \mu P(w \mid C)}{c(w, D_{\text{past}}) + \mu P(w \mid C)}
```

語料長度完全被消去，分數只剩原始次數比。一個在全劇平均分布的字，只要未來的文字比較多，就會被當成未來的字。改為「不平均沒出現過的字」即可達到長度修正原本的目的。

### 1.4 依進度校準門檻

固定門檻（例如 0）不適用於所有進度：越接近結尾，未來模型越小，分數也越小。因此對每個 $`\tau`$ 分別設定門檻：

```math
\delta(\tau) = Q_{q}\Big( \big\{ \text{Spoil}(s \mid \tau;\ \theta^{-e(s)}) : s \in \text{episodes} \le \tau \big\} \Big), \qquad q = 0.9
```

即取「觀眾已看過的集數摘要句子」分數的第 90 百分位數，每句評分時移除它自己那一集（$`\theta^{-e(s)}`$）。這讓已知安全文字的誤報率約為 $`1 - q = 10\%`$，不論觀眾看到哪裡。最多抽 1,500 句，大作品校準約 20 ms。

當 $`\text{Spoil}(s \mid \tau) > \delta(\tau)`$ 時遮蔽，並以下式估計它最像哪一集未來劇情，顯示在提示中：

```math
\hat e = \arg\max_{e > \tau} \sum_{w \in s} \log \frac{c(w, e) + \mu_2 P(w \mid \theta_{\text{future}})}{(|e| + \mu_2)\, P(w \mid \theta_{\text{future}})}, \qquad \mu_2 = 200
```

### 1.5 角色暱稱展開

評分前先把暱稱後面補上正式名稱，例如 "chicken man" → "chicken man gus fring"，讓間接指涉與摘要共用詞彙（`sources/aliases.json`，7 部作品）。

### 1.6 觀看進度估計（沿用 0.2.0）

對最後看過的集數 $`\tau`$ 做貝氏更新：

```math
P(\tau \mid E) \propto P(\tau) \prod_{(e, k) \in E} \begin{cases} p_k & \tau \ge e \\ 1 - p_k & \tau < e \end{cases}
\qquad p_{\text{confirmed}} = 0.995,\ p_{\text{browse}} = 0.68
```

先驗由存活函數 $`S(e) = 0.7\,(1 - e^{-7(N - e)/120})`$ 推得（越早播出的集數越可能已看過），掃描時用較保守的第 20 百分位數作為 $`\tau`$。

---

## 2. 調參與評估方法

### 2.1 不依賴門檻的指標

主要指標改為 ROC-AUC 與 PR-AUC，95% 信賴區間取 2,000 次 bootstrap 重抽。另列兩個簡單基準：全判不暴雷（Accuracy 0.667）與全判暴雷（F1 0.500）。原報告 Multinomial NB 的 F1 0.568 只比全判暴雷略高。

### 2.2 不碰測試集的門檻調整（RQ1）

以 $`k = 5`$ 折分層交叉驗證取得訓練資料的 out-of-fold 分數 $`\hat s_i`$，選擇使 F1 最大的門檻：

```math
t^\ast = \arg\max_t \ \text{F1}\big(\{ y_i \},\ \{ \mathbb{1}[\hat s_i > t] \}\big)
```

訓練資料含 Reddit 時，只用 Reddit 樣本調門檻，因為它最接近目標文字。同一批 out-of-fold 分數也提供 in-domain AUC。

### 2.3 合併訓練的修正（RQ1）

- **詞彙聯集：** 取每個來源各自最常見的 25,000 個詞再取聯集。原本合併後取前 25,000 個詞，IMDb 佔 97% 的文件，Reddit 的作品專有詞幾乎都會被排除。
- **重複抽樣：** 新增 Reddit 重複 $`k = \text{round}(|\text{IMDb}| / |\text{Reddit}|)`$ 次的條件，使兩個來源權重相近。交叉驗證時同一則留言的複本放在同一折，避免洩漏。

### 2.4 Leave-one-out 的長度洩漏

未修正長度的分數中含有 $`\log \frac{|D_{\text{past}}| + \alpha|V|}{|D_{\text{future}}| + \alpha|V|}`$ 這一項。移除受測句子所屬集數時，只有該集所在的一側變短：該集屬於過去時這一項變小，屬於未來時變大，於是分數間接得知了答案。修正方式是移除該集的字詞次數，但 $`|D_{\text{past}}|`$、$`|D_{\text{future}}|`$ 保持原值。另外加入一個完全不需移除集數的評估：以 Wikipedia 摘要建模，用同一集的 Reddit 摘要句子測試（不同作者的寫法，接近實際使用）。

---

## 3. 結果

### 3.1 RQ1：Reddit-only 訓練，72 筆隱性劇透測試集

| 模型 | ROC-AUC [95% CI] | PR-AUC | 預設規則 | 交叉驗證門檻 P / R / F1 | In-domain AUC |
|---|---|---:|---|---|---:|
| Multinomial NB | 0.747 [0.61, 0.86] | 0.642 | 全判不暴雷 | 0.58 / 0.75 / 0.65 | 0.63 |
| Bernoulli NB | 0.782 [0.66, 0.89] | 0.647 | 全判不暴雷 | 0.33 / 1.00 / 0.50 | 0.61 |
| Logistic Regression | 0.796 [0.68, 0.90] | 0.657 | 全判不暴雷 | 0.38 / 1.00 / 0.55 | 0.60 |
| Linear SVM | 0.793 [0.67, 0.90] | 0.689 | 全判不暴雷 | 0.50 / 0.79 / 0.61 | 0.63 |

隨機基準 ROC-AUC 0.50、PR-AUC 0.33。訓練留言較長、測試句子較短，分數尺度不同，所以在訓練資料上調的門檻搬到測試集效果不穩定（Bernoulli NB 全判暴雷）。IMDb 條件需要 IMDb 資料檔，這台機器上沒有，尚未重跑。

### 3.2 平滑方式比較（消融，平均 AUC）

| 評分器 | Wikipedia 建模 → Reddit 句子 | Leave-one-out（長度固定） |
|---|---:|---:|
| 加法平滑 α=0.5 + df 權重（0.2.0 的作法） | 0.792 | 0.666 |
| **加法平滑 α=0.5，略過未出現字（採用）** | **0.788** | **0.686** |
| 加法平滑 + 長度修正 | 0.778 | 0.685 |
| Dirichlet μ=2000 + 長度修正（原型） | 0.757 | 0.664 |

四種評分器使用相同分詞器，只差在公式，所以數值與 3.3 節（原版程式）略有差異。修正長度洩漏前，0.2.0 作法的 leave-one-out AUC 為 0.75，修正後為 0.67。

### 3.3 進度模型三項評估

| 評估 | 0.2.0 評分器 | 新版 |
|---|---|---|
| A. Wikipedia 建模 → Reddit 句子（10 部，30 個進度點） | AUC 0.777，誤報率 0.18 | AUC 0.783，誤報率 0.12 |
| B. Leave-one-out（13 部，39 個進度點） | AUC 0.648，誤報率 0.23 | AUC 0.686，誤報率 0.10 |
| C. RQ1 隱性劇透測試集 | AUC 0.424 | AUC 0.505（加 Wikipedia）／0.467（再加暱稱） |

在 C 上，Reddit 分類器為 0.796，與進度分數做 rank 平均反而降到 0.668。

---

## 4. 解讀與下一步

- **兩種訊號各自負責不同的事。** 進度模型擅長判斷「這段描述屬於哪一集」（A、B），但無法辨識換句話說的劇透（C）；分類器能分辨「劇透語氣」與猜測、感想（C 上 0.80），但不知道觀眾的進度。直接平均分數無效。第 5 節的兩因子模型就是「先判斷是否在談劇情，再判斷是否在進度之後」的作法。
- **真實測試集。** 第 5 節以 Reddit spoiler 標記自動取得 1,674 筆暴雷樣本，但標記本身有雜訊（有人標猜測、有人不標）。仍建議兩人獨立標註部分樣本並回報 Cohen's κ。
- **暱稱字典的效果需在新測試集上重測。** 字典撰寫時已看過測試句子，在 C 上的結果偏樂觀，而它在 C 上也沒有提升。
- **擴充功能目前以整則留言為單位遮蔽**，尚未恢復逐句遮蔽。

## 5. 真實資料與最終模型

### 5.1 資料：以 spoiler 標記作為標籤（distant supervision）

Reddit 官方 API 對爬蟲回 403，所以改用公開封存：PullPush 搜尋討論串，Arctic Shift 下載留言樹（`scripts/crawl_reddit.py`）。共 10 部作品、364 個單集討論串、266,189 則留言，其中 2,284 則含 spoiler 標記（`>!…!<` 或 r/anime 舊式 `[…](/s "…")`）。

- **暴雷樣本**：被標記的文字，共 1,674 段。**安全樣本**：未標記的留言，依長度配對，每筆暴雷配 3 筆，共 5,022 段。
- **觀眾進度**：第 E 集討論串的讀者都看過第 E 集，所以 $`\tau = E`$。不需人工標註進度。
- **防止洩漏**：每個討論串依留言 ID 分成兩半，一半只當作「粉絲用語」語料，另一半只當作測試樣本；被標記的暴雷文字不進入任何集數模型。
- 原始留言只存在 `data/reddit/`（不進 git），`research/real/threads.json` 只記錄討論串 ID。

### 5.2 最終模型：兩因子

```math
P(\text{spoiler} \mid s, \tau) = \underbrace{\sigma(a_0 + a_1 T(s))}_{\text{在談劇情嗎}} \times \underbrace{\sigma(c_0 + c_1 F(s, \tau))}_{\text{劇情在進度之後嗎}}, \qquad \sigma(x) = \frac{1}{1 + e^{-x}}
```

```math
T(s) = \frac{1}{n}\sum_{w \in s} \log \frac{P(w \mid \text{spoiler})}{P(w \mid \text{safe})}, \qquad F(s, \tau) = \text{Spoil}(s \mid \tau)\ \text{（1.2 節）}
```

- $`T`$：Naive Bayes 字詞權重的平均（加一平滑），由 Reddit 標記學得。權重最高的字：*revealed、chapter、later、died、flashback、backstory*；最低：*beautiful、quality、music、watched*。
- $`F`$：1.2 節的進度分數，只用集數摘要。
- 參數：$`a_0 = -0.863,\ a_1 = 4.738,\ c_0 = -0.049,\ c_1 = 2.824`$，$`P > 0.128`$ 即遮蔽。$`F = 0`$（無證據）時第二因子約 0.5。
- 不認得作品時只能算第一因子：$`P = \sigma(a_0 + a_1 T)`$，$`P > 0.245`$ 即遮蔽，取代原本的 IMDb 分類器。

**調參方式。** 兩個因子各用能回答自己問題的資料擬合：$`a`$ 用 Reddit 的「有標記 vs 沒標記」，$`c`$ 用摘要句子的「進度之後 vs 之前」（每句移除自己那一集，長度固定，見 2.4 節）。門檻取兩組資料合併後 F1 最高的值。留一部作品重新擬合，參數幾乎不變（$`a_1`$ 4.40–4.73，$`c_1`$ 2.51–2.94）。

### 5.3 評估：留一部作品（leave-one-show-out）＋兩種測試

每次用其他作品訓練、在留下的作品上測試，模擬「新加入一部作品」。7 部作品有 ≥30 筆暴雷樣本，用於評估。

- **R（Reddit）**：有標記 vs 沒標記的留言，測「像不像劇透」。
- **P（劇情句）**：6,546 句摘要句子，觀眾進度設在每部作品的 25%／50%／75%，集數在進度之後即為暴雷。測「是不是未來的劇情」。R 幾乎測不到這點，因為安全留言多半是感想，把所有劇情敘述都遮掉在 R 上反而得高分。

| 模型 | R AUC | P AUC | 標記暴雷遮蔽率 | 安全留言誤遮 | 未來劇情遮蔽率 | **已看劇情誤遮** |
|---|---:|---:|---:|---:|---:|---:|
| IMDb 分類器（舊備援） | 0.547 | – | – | – | – | – |
| 0.2.0 評分器 | 0.582 | – | – | – | – | – |
| 只用 $`T`$ | 0.747 | 0.509 | – | – | – | – |
| $`\sigma(b_0 + b_1 T + b_2 F')`$，$`F'`$ 加入每集前 400 個粉絲用字，只用 R 擬合（本分支前一版） | 0.774 | 0.666 | 64% | 25% | 80% | **61%** |
| **兩因子（採用）** | 0.719 | 0.782 | 56% | 23% | 77% | **35%** |

加法組合在 R 上最好，但會遮掉 61% 已看過的劇情：在 Breaking Bad 頁面的瀏覽器測試中，它把觀眾已看過集數的討論也遮住了。兩因子模型犧牲部分 R 召回率，誤遮減少約一半；同一頁面上 3 則未來劇情被遮、2 則已看劇情與 1 則中性留言正常顯示。

**也測過但沒有採用**（皆在 `research/real/results.md`）：$`F`$ 加入粉絲留言用字（全文、前 400 字、TF-IDF 選 400／1000 字）、IDF 加權 $`F`$、query likelihood（Dirichlet $`\mu=500`$）、TF-IDF 最近集數、首次出現比例、校準門檻 $`\delta(\tau)`$、$`T \times F`$ 交互項。粉絲用字能提高 R（最高 0.785），但會把「在談這一集」誤當成「在談未來」，使 P 下降；在 P 上沒有任何方法勝過只用摘要的 $`F`$。

### 5.4 限制

- spoiler 標記是有雜訊的標籤；資料以 r/anime 為主，Better Call Saul、Stranger Things、Arcane 標記太少（10–22 筆）無法評估。
- 隱性劇透仍是弱點：在 72 筆 RQ1 測試集上最終模型 AUC 0.56。

## 重現

```
python3 research/rq1/rq1_evaluation.py      # RQ1，加 --imdb <路徑> 以執行 IMDb 條件
node research/progress/evaluate.mjs         # 進度模型三項評估
python3 scripts/build_catalog.py            # 重建集數資料（Reddit + Wikipedia + 暱稱）
python3 scripts/crawl_reddit.py             # 爬取 Reddit 討論串（需網路，可中斷續爬）
python3 research/real/build_dataset.py      # 建立暴雷／安全樣本
node research/real/experiment.mjs           # 真實資料實驗，輸出 extension/spoiler_model.js
```
