// SpoilerCore: progress-aware spoiler scoring shared by the extension and the offline evaluation.
//
// For a viewer whose last watched episode is tau, two unigram language models are built from
// episode summaries: M_<=tau (episodes <= tau) and M_>tau (episodes > tau).
//
//   F(d, tau) = mean over known terms t in d of log P(t | M_>tau) / P(t | M_<=tau)
//   P(t | M_D) = (tf(t, D) + lambda) / (L_D + lambda * |V|), lambda = 0.5
//
// Words that never occur in the summaries carry no evidence about past vs future and are left out of the mean.
// Additive smoothing avoids the whole-show background distribution used in the original Dirichlet model,
// which places some of the future vocabulary into M_<=tau and blurs the contrast
// (comparison: research/progress/results.md at tag v4-final).
//
// Before scoring, fan nicknames are expanded to canonical names ("chicken man" -> "chicken man gus fring")
// so indirect references share vocabulary with the summaries.
//
// v4 keeps the two sentence matches separate and uses a learned gate to discount watched plot.
// The earlier v3 model uses G(d, tau), the difference between the best future and past sentence matches.
// The older, untrained fallback uses a quantile of scores from episodes the viewer has already seen.
//
// Works as a browser global (globalThis.SpoilerCore) and as a CommonJS module in Node.
(function (root) {
  const STOP = new Set(("a about above after again against all also am an and any are as at be because been before being below " +
    "between both but by can could did do does doing down during each few for from further had has have having he her here hers " +
    "herself him himself his how i if in into is it its itself just me more most my myself no nor not now of off on once only or " +
    "other our ours out over own same she should so some such than that the their theirs them themselves then there these they " +
    "this those through to too under until up very was we were what when where which while who whom why will with would you your " +
    "yours yourself s t d ll m re ve episode season show").split(" "));

  const DEFAULTS = { alpha: 0.5, quantile: 0.9, minTokens: 4, calibrationSentences: 1500 };
  const sentenceSegmenter = typeof Intl !== "undefined" && Intl.Segmenter
    ? new Intl.Segmenter("en", { granularity: "sentence" })
    : null;

  function tokenize(text) {
    const words = String(text || "").toLowerCase().normalize("NFKC").match(/[\p{L}\p{N}]+(?:'[\p{L}]+)?/gu) || [];
    return words.map((w) => w.replace(/'s$/, "")).filter((w) => w.length >= 2 && !STOP.has(w));
  }

  function splitSentences(text, minLength = 20) {
    const value = String(text || "");
    const parts = sentenceSegmenter
      ? Array.from(sentenceSegmenter.segment(value), (s) => s.segment)
      : value.split(/(?<=[.!?])\s+/);
    return parts.map((s) => s.trim()).filter((s) => s.length >= minLength);
  }

  // aliases: { "chicken man": "gus fring", ... } -> function that appends the canonical name after each match.
  function aliasExpander(aliases) {
    const entries = Object.entries(aliases || {}).filter(([k, v]) => k && v).sort((a, b) => b[0].length - a[0].length);
    if (!entries.length) return (text) => String(text || "");
    const lookup = new Map(entries.map(([k, v]) => [k.toLowerCase(), v]));
    const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp("(?<![\\p{L}\\p{N}])(?:" + entries.map(([k]) => escape(k)).join("|") + ")(?![\\p{L}\\p{N}])", "giu");
    return (text) => String(text || "").replace(pattern, (match) => match + " " + lookup.get(match.toLowerCase()));
  }

  // episodes: [{ number, text, terms? }] in story order. `terms` = extra word counts { word: n } (fan-comment
  // vocabulary shipped as counts, not text); it adds to the language models but not to threshold calibration.
  // Returns an index with per-episode counts and lazy split caches.
  function buildIndex(episodes, options = {}) {
    const expand = aliasExpander(options.aliases);
    const sorted = [...episodes].sort((a, b) => a.number - b.number);
    const counts = sorted.map((e) => {
      const m = new Map();
      for (const w of tokenize(expand(e.text))) m.set(w, (m.get(w) || 0) + 1);
      for (const [w, n] of Object.entries(e.terms || {})) m.set(w, (m.get(w) || 0) + n);
      return m;
    });
    const lengths = counts.map((m) => { let n = 0; for (const c of m.values()) n += c; return n; });
    const cf = new Map();
    for (const m of counts) for (const [w, c] of m) cf.set(w, (cf.get(w) || 0) + c);
    return {
      numbers: sorted.map((e) => e.number), texts: sorted.map((e) => e.text), counts, lengths, cf,
      total: lengths.reduce((a, b) => a + b, 0), vocab: cf.size, expand,
      options: { ...DEFAULTS, ...options }, splits: new Map(), thresholds: new Map(),
    };
  }

  function split(index, tau) {
    if (index.splits.has(tau)) return index.splits.get(tau);
    const past = { m: new Map(), len: 0 }, future = { m: new Map(), len: 0 };
    index.numbers.forEach((n, k) => {
      const side = n <= tau ? past : future;
      for (const [w, c] of index.counts[k]) side.m.set(w, (side.m.get(w) || 0) + c);
      side.len += index.lengths[k];
    });
    const result = { past, future };
    index.splits.set(tau, result);
    return result;
  }

  // Score one text for a viewer at tau.
  // exclude = position k of an episode to hold out (evaluation only). Its word counts are removed, but the
  // past/future lengths are kept: shrinking only the side that held the episode would tell the score which
  // side the text came from.
  function spoil(text, index, tau, options = {}) {
    const alpha = options.alpha ?? index.options.alpha;
    const tokens = tokenize(index.expand(text));
    const { past, future } = split(index, tau);
    const held = options.exclude ?? -1;
    const heldCounts = held >= 0 ? index.counts[held] : null;
    const heldPast = held >= 0 && index.numbers[held] <= tau;
    const pastDen = past.len + alpha * index.vocab, futureDen = future.len + alpha * index.vocab;
    let sum = 0, used = 0, weightSum = 0;
    const terms = [];
    const idf = options.idf ? episodeIdf(index) : null;
    for (const w of tokens) {
      const own = heldCounts ? heldCounts.get(w) || 0 : 0;
      if ((index.cf.get(w) || 0) - own <= 0) continue;
      const cPast = (past.m.get(w) || 0) - (heldPast ? own : 0);
      const cFuture = (future.m.get(w) || 0) - (held >= 0 && !heldPast ? own : 0);
      const r = Math.log(((cFuture + alpha) / futureDen) / ((cPast + alpha) / pastDen));
      const weight = idf ? idf.get(w) : 1;
      sum += weight * r;
      weightSum += weight;
      used++;
      terms.push([w, r]);
    }
    terms.sort((a, b) => b[1] - a[1]);
    return { score: weightSum ? sum / weightSum : 0, tokens: tokens.length, known: used, terms: terms.slice(0, 5) };
  }

  // idf(w) = log(N / df(w)): words that occur in few episodes (a new character, one event) say more about *when*
  // than words found everywhere (the main cast, "fight").
  function episodeIdf(index) {
    if (!index.idf) {
      const df = new Map();
      for (const m of index.counts) for (const w of m.keys()) df.set(w, (df.get(w) || 0) + 1);
      index.idf = new Map([...df].map(([w, d]) => [w, Math.log(index.numbers.length / d) + 0.1]));
    }
    return index.idf;
  }

  // Which future episode does the text most resemble? Per-episode likelihood smoothed toward the future model.
  function likelyEpisode(text, index, tau, mu2 = 200) {
    const tokens = tokenize(index.expand(text));
    const { future } = split(index, tau);
    let best = 0, bestScore = -Infinity;
    index.numbers.forEach((n, k) => {
      if (n <= tau) return;
      let s = 0;
      for (const w of tokens) {
        const pf = ((future.m.get(w) || 0) + 1) / (future.len + index.vocab);
        s += Math.log(((index.counts[k].get(w) || 0) + mu2 * pf) / (index.lengths[k] + mu2) / pf);
      }
      if (s > bestScore) { bestScore = s; best = n; }
    });
    return best;
  }

  // Threshold for viewers at tau: q-quantile of held-out scores of sentences from episodes <= tau.
  function threshold(index, tau, options = {}) {
    const q = options.quantile ?? index.options.quantile;
    const key = tau + ":" + q;
    if (index.thresholds.has(key)) return index.thresholds.get(key);
    const candidates = [];
    index.numbers.forEach((n, k) => {
      if (n <= tau) for (const sentence of splitSentences(index.texts[k], 40)) candidates.push([sentence, k]);
    });
    const step = Math.max(1, Math.ceil(candidates.length / index.options.calibrationSentences));
    const scores = [];
    for (let i = 0; i < candidates.length; i += step) {
      const r = spoil(candidates[i][0], index, tau, { exclude: candidates[i][1] });
      if (r.known >= index.options.minTokens) scores.push(r.score);
    }
    scores.sort((a, b) => a - b);
    // No seen summaries: fall back to a fixed margin above "no evidence" (score 0).
    const value = scores.length >= 20 ? scores[Math.min(scores.length - 1, Math.floor(q * scores.length))] : 0.5;
    index.thresholds.set(key, value);
    return value;
  }

  // Full decision for one passage. Returns null when the passage is too short to judge.
  function assess(text, index, tau, options = {}) {
    const r = spoil(text, index, tau, options);
    if (r.known < (options.minTokens ?? index.options.minTokens)) return null;
    const t = threshold(index, tau, options);
    return { ...r, threshold: t, spoiler: r.score > t, episode: r.score > t ? likelyEpisode(text, index, tau) : 0 };
  }

  // ---------------------------------------------------------------- retrieval-style progress signals
  // Q(s, tau) = log [ sum_{e > tau} P(e | s) / sum_{e <= tau} P(e | s) ],   P(e | s) ∝ prod_{w in s} P(w | theta_e)
  // Query likelihood: which episode is the passage about? Each episode is a document with a Dirichlet-smoothed
  // unigram model, P(w | theta_e) = (c(w, e) + mu * P(w | C)) / (|e| + mu); uniform prior over episodes.
  function queryOdds(text, index, tau, mu = 500, exclude = -1) {
    const tokens = tokenize(index.expand(text)).filter((w) => index.cf.has(w));
    if (!tokens.length) return 0;
    const ll = index.counts.map((m, k) => {
      let s = 0;
      for (const w of tokens) s += Math.log(((m.get(w) || 0) + mu * index.cf.get(w) / index.total) / (index.lengths[k] + mu));
      return s;
    });
    const top = Math.max(...ll);
    let future = 0, past = 0;
    index.numbers.forEach((n, k) => { if (k === exclude) return; const p = Math.exp(ll[k] - top); if (n > tau) future += p; else past += p; });
    return Math.max(-30, Math.min(30, Math.log((future + 1e-12) / (past + 1e-12))));
  }

  // U(s, tau) = share of the passage's known words whose first appearance in the story is after tau
  // ("mentions something the viewer has not met yet"). First appearance = first episode with count >= 2.
  function firstMentionRate(text, index, tau) {
    if (!index.firstSeen) {
      index.firstSeen = new Map();
      index.numbers.forEach((n, k) => { for (const [w, c] of index.counts[k]) if (c >= 2 && !index.firstSeen.has(w)) index.firstSeen.set(w, n); });
    }
    let known = 0, later = 0;
    for (const w of tokenize(index.expand(text))) {
      const first = index.firstSeen.get(w);
      if (first === undefined) continue;
      known++;
      if (first > tau) later++;
    }
    return known ? later / known : 0;
  }

  // ---------------------------------------------------------------- novelty: has the viewer met this yet?
  // F compares how often the pooled past and future summaries use each word, so it measures *which side mentions a word
  // more*, not *whether it is new*. A character introduced just before tau is mentioned more in later summaries, so plot
  // from the episode the viewer just watched looks like future plot. Novelty asks whether the story has used it yet:
  //   U(s, tau)  = log (new words + 0.5) / (old words + 0.5)    over the passage's content words found in the summaries;
  //                new = first used in the summaries after tau, old = used by tau
  //   PN(s, tau) = log (new pairs + 0.5) / (old pairs + 0.5)    over pairs of distinctive words of the passage (each in at
  //                most PAIR_MAX_DF of the episodes) that some summary sentence uses together; new = first together after tau.
  //                "hank" + "heisenberg" is a pair the story only joins late, although both words appear early.
  // Like F, both are 0 when there is no evidence (nothing known), positive for new material and negative for old.
  // options.exclude = position k of an episode to ignore (evaluation: the test sentence's own episode).
  const PAIR_MAX_DF = 0.3, PAIR_MAX_WORDS = 40;
  // First two episodes that use a word or pair, packed in one number: first + 4096 * second (0 = none), so the
  // maps stay small enough for a content script (about 200k pairs for the longest show).
  const EP = 4096;
  const noteFirst = (map, key, n) => {
    const v = map.get(key);
    if (v === undefined) map.set(key, n);
    else if (v < EP && v !== n) map.set(key, v + EP * n);
  };
  const firstExcept = (v, held) => {
    if (v === undefined) return undefined;
    const first = v % EP, second = Math.floor(v / EP);
    return first !== held ? first : second || undefined;
  };
  function noveltyIndex(index) {
    if (index.novelty) return index.novelty;
    const df = new Map();
    for (const m of index.counts) for (const w of m.keys()) df.set(w, (df.get(w) || 0) + 1);
    const maxDf = Math.max(2, PAIR_MAX_DF * index.numbers.length);
    const ids = new Map();   // distinctive word -> id; a pair is the number id(a) * 2^20 + id(b), id(a) < id(b)
    for (const [w, d] of df) if (d <= maxDf) ids.set(w, ids.size);
    const words = new Map(), pairs = new Map();
    index.numbers.forEach((n, k) => {
      for (const w of index.counts[k].keys()) noteFirst(words, w, n);
      for (const sentence of splitSentences(index.texts[k], 15)) {
        const ws = [...new Set(tokenize(index.expand(sentence)).map((w) => ids.get(w)).filter((i) => i !== undefined))].sort((a, b) => a - b);
        for (let i = 0; i < ws.length; i++) for (let j = i + 1; j < ws.length; j++) noteFirst(pairs, ws[i] * 1048576 + ws[j], n);
      }
    });
    index.novelty = { words, pairs, ids, df };
    return index.novelty;
  }
  function novelty(text, index, tau, options = {}) {
    const { words, pairs, ids, df } = noveltyIndex(index);
    const held = options.exclude >= 0 ? index.numbers[options.exclude] : undefined;
    const tokens = [...new Set(tokenize(index.expand(text)))];
    let known = 0, later = 0;
    for (const w of tokens) { const f = firstExcept(words.get(w), held); if (f === undefined) continue; known++; if (f > tau) later++; }
    const ws = tokens.filter((w) => ids.has(w)).slice(0, PAIR_MAX_WORDS).sort((a, b) => ids.get(a) - ids.get(b));
    let knownPairs = 0, laterPairs = 0;
    const found = [];
    for (let i = 0; i < ws.length; i++) for (let j = i + 1; j < ws.length; j++) {
      const f = firstExcept(pairs.get(ids.get(ws[i]) * 1048576 + ids.get(ws[j])), held);
      if (f === undefined) continue;
      knownPairs++;
      if (f > tau) { laterPairs++; found.push([ws[i], ws[j], f, -Math.log(df.get(ws[i]) * df.get(ws[j]))]); }
    }
    // For explanations: the new pairs made of the rarest words first ("heisenberg + bathroom" before "goes + room").
    const newPairs = found.sort((a, b) => b[3] - a[3]).slice(0, 5).map(([a, b, f]) => [a, b, f]);
    const logOdds = (later, known) => Math.log((later + 0.5) / (known - later + 0.5));
    return { U: logOdds(later, known), PN: logOdds(laterPairs, knownPairs), words: known, newWords: later, pairs: knownPairs, laterPairs, newPairs };
  }

  // Top-k content words of a list of texts, as { word: count }: how fan comments are stored in the catalog.
  function topTerms(texts, k) {
    const counts = new Map();
    for (const text of texts) for (const w of tokenize(text)) counts.set(w, (counts.get(w) || 0) + 1);
    return Object.fromEntries([...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, k));
  }

  // ---------------------------------------------------------------- spoiler language (show-independent)
  // T(d) = mean over known terms t in d (stop words kept) of log P(t | c) / P(t | c_bar).
  // The weights are Naive Bayes log-ratios learned from Reddit spoiler tags (research/real/experiment.mjs at tag v4-final).
  // Unigrams: adding bigrams did not help in leave-one-show-out tests and doubles the model size.
  function styleTokens(text) {
    return String(text || "").toLowerCase().normalize("NFKC").match(/[\p{L}\p{N}']+/gu) || [];
  }

  function languageEvidence(d, weights) {
    let sum = 0;
    let known = 0;
    for (const t of styleTokens(d)) {
      if (!Object.hasOwn(weights, t)) continue;
      sum += weights[t];
      known++;
    }
    return { score: known ? sum / known : 0, known };
  }

  function languageScore(d, weights) {
    return languageEvidence(d, weights).score;
  }

  // P(c | d, tau) = sigma(a0 + a1*T(d)) * sigma(b0 + b1*F_tilde(d, tau) + b2*G(d, tau)).
  // The first factor alone (F = null) is the rule for pages of an unknown show.
  function spoilerProbability(T, F, model, G = 0) {
    const sigma = (x) => 1 / (1 + Math.exp(-x));
    const p = sigma(model.a0 + model.a1 * T);
    return F === null ? p : p * sigma((model.b0 ?? model.c0) + (model.b1 ?? model.c1) * F + (model.b2 ?? 0) * G);
  }

  // Both training and scanning use this guard. Score zero denotes an abstention.
  function scoreEvidence(tone, timeline, model) {
    if (!tone.known || timeline?.known === 0) return 0;
    if (timeline === null) return spoilerProbability(tone.score, null, model);
    const F = model.version >= 3 ? weightedFutureScore(timeline) : timeline.score;
    return spoilerProbability(tone.score, F, model, timeline.match);
  }

  function scorePassage(d, index, tau, model) {
    if (model.version === 4) return transferScore(d, index, tau, model);
    if (index && !(index.numbers.at(-1) > tau)) return 0;
    const tone = languageEvidence(d, model.weights);
    if (!tone.known || !index) return scoreEvidence(tone, null, model);
    const timeline = spoil(d, index, tau);
    if (timeline.known && model.b2) timeline.match = plotMatch(d, index, tau);
    return scoreEvidence(tone, timeline, model);
  }

  // The whole decision for one passage, as the extension makes it (model = spoiler_model.js).
  //   P(spoiler | s, tau) = sigma(a0 + a1*T(s)) * sigma(bias + sum_k w_k * x_k(s, tau))
  // where model.future = { bias, F, U, PN } names the "after tau?" features and their weights (version 3);
  // version-2 models have only c0 + c1*F. index = null for a page of an unknown show: P = sigma(a0 + a1*T).
  // options.threshold overrides model.threshold (sensitivity presets); options.exclude is passed on (evaluation).
  function spoilerScore(text, index, tau, model, options = {}) {
    const sigma = (x) => 1 / (1 + Math.exp(-x));
    const T = languageScore(text, model.weights);
    const story = sigma(model.a0 + model.a1 * T);
    if (!index) return { T, story, p: story, flag: story > (options.threshold ?? model.textOnlyThreshold) };
    const future = model.future || { bias: model.c0, F: model.c1 };
    const x = { F: spoil(text, index, tau, options).score };
    if (future.U !== undefined || future.PN !== undefined) {
      const n = novelty(text, index, tau, options);
      Object.assign(x, { U: n.U, PN: n.PN, newPairs: n.newPairs });
    }
    let z = future.bias;
    for (const [k, w] of Object.entries(future)) if (k !== "bias") z += w * (x[k] || 0);
    const after = sigma(z), p = story * after;
    return { T, ...x, story, after, p, flag: p > (options.threshold ?? model.threshold) };
  }

  // Area under the ROC curve (Mann-Whitney, ties count half).
  function auc(pos, neg) {
    const all = pos.map((s) => [s, 1]).concat(neg.map((s) => [s, 0])).sort((a, b) => a[0] - b[0]);
    let rankSum = 0;
    for (let i = 0; i < all.length;) {
      let j = i;
      while (j < all.length && all[j][0] === all[i][0]) j++;
      for (let k = i; k < j; k++) if (all[k][1]) rankSum += (i + j + 1) / 2;
      i = j;
    }
    return pos.length && neg.length ? (rankSum - pos.length * (pos.length + 1) / 2) / (pos.length * neg.length) : NaN;
  }

  // Catalog episode -> text used for the language models (all available sources joined).
  function episodeText(episode) {
    if (episode.texts) return Object.values(episode.texts).filter(Boolean).join("\n");
    return episode.summary || "";
  }

  const api = { STOP, DEFAULTS, tokenize, splitSentences, aliasExpander, buildIndex, split, spoil, likelyEpisode, threshold, assess, auc, episodeText, styleTokens, languageScore, spoilerProbability, spoilerScore, topTerms, queryOdds, firstMentionRate, novelty };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.SpoilerCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
