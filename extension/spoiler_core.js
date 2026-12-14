// SpoilerCore: progress-aware spoiler scoring shared by the extension and the offline evaluation.
//
// For a viewer whose last watched episode is tau, two unigram language models are built from
// episode summaries: theta_past (episodes <= tau) and theta_future (episodes > tau).
//
//   Spoil(s | tau) = mean over words w of s seen in the show's summaries of  log P(w | theta_future) / P(w | theta_past)
//   P(w | theta_D) = ( c(w, D) + alpha ) / ( |D| + alpha * |V| )        additive smoothing, alpha = 0.5
//
// Words that never occur in the summaries carry no evidence about past vs future and are left out of the mean.
// Additive smoothing is used rather than Dirichlet smoothing toward the whole-show distribution: that
// background includes the future episodes, so it leaks future words into theta_past and blurs the contrast
// (see research/progress/results.md for the comparison).
//
// Before scoring, fan nicknames are expanded to canonical names ("chicken man" -> "chicken man gus fring")
// so indirect references share vocabulary with the summaries.
//
// The decision threshold depends on tau: it is the q-quantile of scores of summary sentences from
// episodes the viewer has already seen (each scored with its own episode held out). That bounds the
// false-positive rate on known-safe text at about 1 - q, whatever the viewer's progress.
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

  function tokenize(text) {
    const words = String(text || "").toLowerCase().normalize("NFKC").match(/[\p{L}\p{N}]+(?:'[\p{L}]+)?/gu) || [];
    return words.map((w) => w.replace(/'s$/, "")).filter((w) => w.length >= 2 && !STOP.has(w));
  }

  function splitSentences(text, minLength = 20) {
    const value = String(text || "");
    const parts = typeof Intl !== "undefined" && Intl.Segmenter
      ? [...new Intl.Segmenter("en", { granularity: "sentence" }).segment(value)].map((s) => s.segment)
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

  // episodes: [{ number, text }] in story order. Returns an index with per-episode counts and lazy split caches.
  function buildIndex(episodes, options = {}) {
    const expand = aliasExpander(options.aliases);
    const sorted = [...episodes].sort((a, b) => a.number - b.number);
    const counts = sorted.map((e) => {
      const m = new Map();
      for (const w of tokenize(expand(e.text))) m.set(w, (m.get(w) || 0) + 1);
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
    let sum = 0, used = 0;
    const terms = [];
    for (const w of tokens) {
      const own = heldCounts ? heldCounts.get(w) || 0 : 0;
      if ((index.cf.get(w) || 0) - own <= 0) continue;
      const cPast = (past.m.get(w) || 0) - (heldPast ? own : 0);
      const cFuture = (future.m.get(w) || 0) - (held >= 0 && !heldPast ? own : 0);
      const r = Math.log(((cFuture + alpha) / futureDen) / ((cPast + alpha) / pastDen));
      sum += r;
      used++;
      terms.push([w, r]);
    }
    terms.sort((a, b) => b[1] - a[1]);
    return { score: used ? sum / used : 0, tokens: tokens.length, known: used, terms: terms.slice(0, 5) };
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

  const api = { STOP, DEFAULTS, tokenize, splitSentences, aliasExpander, buildIndex, split, spoil, likelyEpisode, threshold, assess, auc, episodeText };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.SpoilerCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
