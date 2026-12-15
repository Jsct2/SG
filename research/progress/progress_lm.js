// Progress-aware spoiler scoring with past/future language models.
//
//   Spoil(s | tau) = (1/|s|) * sum_{w in s} log( P(w | theta_future) / P(w | theta_past) )
//   P(w | theta_D) = ( c(w, D) + mu * P(w | C) ) / ( |D| + mu )      (Dirichlet smoothing)
//   each word's log-ratio is centred by log((|D_past| + mu) / (|D_future| + mu)) so unseen words score 0
//
// theta_past is built from episodes 0..tau (what the viewer has seen),
// theta_future from episodes tau+1..N-1. A sentence is a spoiler for this viewer
// when it "sounds like" the future more than the past.
(function (root) {
  const STOP = new Set(("a about above after again against all also am an and any are as at be because been before being below between both but by can could did do does doing down during each few for from further had has have having he her here hers herself him himself his how i if in into is it its itself just me more most my myself no nor not now of off on once only or other our ours out over own same she should so some such than that the their theirs them themselves then there these they this those through to too under until up very was we were what when where which while who whom why will with would you your yours yourself s t d ll m re ve episode season").split(" "));

  function tokenize(text) {
    const words = String(text).toLowerCase().normalize("NFKC").match(/[\p{L}\p{N}]+(?:'[\p{L}]+)?/gu) || [];
    return words.map((w) => w.replace(/'s$/, "")).filter((w) => w.length >= 2 && !STOP.has(w));
  }

  function countTerms(tokens) {
    const m = new Map();
    for (const w of tokens) m.set(w, (m.get(w) || 0) + 1);
    return m;
  }

  // episodes: [{ id: "S1E1", text: "..." }, ...] in story order
  function buildIndex(episodes) {
    const counts = episodes.map((e) => countTerms(tokenize(e.text)));
    const lengths = counts.map((m) => [...m.values()].reduce((a, b) => a + b, 0));
    const cf = new Map();
    for (const m of counts) for (const [w, c] of m) cf.set(w, (cf.get(w) || 0) + c);
    const total = lengths.reduce((a, b) => a + b, 0);
    // prefix[k] = cumulative counts of episodes 0..k-1 (computed lazily per tau)
    return { ids: episodes.map((e) => e.id), counts, lengths, cf, total, vocab: cf.size };
  }

  function background(index, w) {
    return ((index.cf.get(w) || 0) + 1) / (index.total + index.vocab + 1);
  }

  // Sum counts over an episode range, optionally excluding one episode (leave-one-out evaluation).
  function rangeCounts(index, from, to, exclude) {
    const m = new Map();
    let len = 0;
    for (let k = from; k <= to; k++) {
      if (k === exclude) continue;
      for (const [w, c] of index.counts[k]) m.set(w, (m.get(w) || 0) + c);
      len += index.lengths[k];
    }
    return { m, len };
  }

  // tau = index of the last episode the viewer has watched (-1 = has seen nothing)
  function splitModels(index, tau, exclude = -1) {
    const n = index.counts.length;
    return {
      past: rangeCounts(index, 0, tau, exclude),
      future: rangeCounts(index, tau + 1, n - 1, exclude),
    };
  }

  function prob(model, index, w, mu) {
    return ((model.m.get(w) || 0) + mu * background(index, w)) / (model.len + mu);
  }

  function spoil(sentence, index, models, mu = 2000) {
    const tokens = tokenize(sentence);
    if (!tokens.length) return { score: 0, terms: [] };
    // Length-bias correction: a word seen in neither range would otherwise get
    // log((|past|+mu)/(|future|+mu)) for free; subtracting it centres unseen words at 0.
    const bias = Math.log((models.past.len + mu) / (models.future.len + mu));
    let sum = 0;
    const terms = [];
    for (const w of tokens) {
      const r = Math.log(prob(models.future, index, w, mu) / prob(models.past, index, w, mu)) - bias;
      sum += r;
      terms.push([w, r]);
    }
    terms.sort((a, b) => b[1] - a[1]);
    return { score: sum / tokens.length, terms: terms.slice(0, 5) };
  }

  function splitSentences(text) {
    if (typeof Intl !== "undefined" && Intl.Segmenter) {
      return [...new Intl.Segmenter("en", { granularity: "sentence" }).segment(text)].map((s) => s.segment.trim()).filter((s) => s.length > 20);
    }
    return text.split(/(?<=[.!?])\s+/).filter((s) => s.length > 20);
  }

  // Area under the ROC curve via the rank-sum (Mann-Whitney) statistic.
  function auc(pos, neg) {
    const all = pos.map((s) => [s, 1]).concat(neg.map((s) => [s, 0])).sort((a, b) => a[0] - b[0]);
    let rankSum = 0;
    for (let i = 0; i < all.length; ) {
      let j = i;
      while (j < all.length && all[j][0] === all[i][0]) j++;
      const avgRank = (i + j + 1) / 2;
      for (let k = i; k < j; k++) if (all[k][1]) rankSum += avgRank;
      i = j;
    }
    return (rankSum - (pos.length * (pos.length + 1)) / 2) / (pos.length * neg.length);
  }

  // Leave-one-episode-out evaluation: each sentence from episode e is scored with
  // episode e removed from both models, and is a true spoiler iff e > tau.
  function evaluate(episodes, index, taus, mu = 2000, otherScore = null) {
    const sentences = [];
    episodes.forEach((e, k) => splitSentences(e.text).forEach((s) => sentences.push({ s, k })));
    const rows = [];
    for (const tau of taus) {
      const cache = new Map();
      const pos = [], neg = [], posB = [], negB = [];
      let tp = 0, fp = 0, fn = 0;
      for (const { s, k } of sentences) {
        if (!cache.has(k)) cache.set(k, splitModels(index, tau, k));
        const sc = spoil(s, index, cache.get(k), mu).score;
        const isSpoiler = k > tau;
        (isSpoiler ? pos : neg).push(sc);
        if (sc > 0 && isSpoiler) tp++; else if (sc > 0) fp++; else if (isSpoiler) fn++;
        if (otherScore) (isSpoiler ? posB : negB).push(otherScore(s));
      }
      rows.push({
        tau: index.ids[tau] || "nothing",
        spoilers: pos.length, safe: neg.length,
        auc: +auc(pos, neg).toFixed(3),
        precision: +(tp / Math.max(1, tp + fp)).toFixed(3),
        recall: +(tp / Math.max(1, tp + fn)).toFixed(3),
        baselineAuc: otherScore ? +auc(posB, negB).toFixed(3) : null,
      });
    }
    return { sentences: sentences.length, rows };
  }

  const api = { tokenize, buildIndex, splitModels, spoil, splitSentences, auc, evaluate };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ProgressLM = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
