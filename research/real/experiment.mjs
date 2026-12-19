// Experiments on the real Reddit spoiler dataset (research/real/build_dataset.py).
//
//   node research/real/experiment.mjs
//
// Every passage comes from the discussion thread of episode E, so the reader's progress is tau = E.
// Evaluation is leave-one-show-out: anything learned (word weights, combination weights, thresholds) is
// trained on the other shows and applied to the held-out show, which mimics adding a new show.
//
// Signals compared (each is a single, explainable number per passage):
//   T  spoiler language   (1/n_d) sum_t log P(t | c) / P(t | c_bar), multinomial Naive Bayes over words, add-1 smoothing,
//                          trained on spoiler-tagged vs untagged passages of the other shows
//   F  future evidence     SpoilerCore past/future language-model score (extension/spoiler_core.js)
//        F_sum: slide definition of F(d, tau), using episode summaries only
//        F_fan: summaries + fan comments of each episode's thread (model half only)
//        F_top: fan comments reduced to the top-K terms per episode; F_tf*: TF-IDF-selected terms; Fi_*: IDF-weighted mean
//   Q  query likelihood    log [ sum_{e>tau} P(e|s) / sum_{e<=tau} P(e|s) ],  P(e|s) ∝ prod_w P(w | theta_e),
//                          Dirichlet-smoothed per-episode models (classic IR query likelihood)
//   N  nearest episode     best TF-IDF cosine to a future episode minus best to a past episode
//   U  first-mention rate  share of words first seen after tau
//   L  logistic combination  P(spoiler) = sigma(b0 + b1 T + b2 F), weights fitted on the other shows
//   Product (ships)        P(c | d, tau) = sigma(a0 + a1 T(d)) * sigma(b0 + b1 F_tilde(d, tau) + b2 G(d, tau))
//
// Two tests: R = Reddit passages (spoiler-tagged vs not); P = summary sentences for viewers at 25/50/75% of a show
// (e(d) > tau, own episode held out). Also test the same Reddit summary sentence at tau = e(d)-1 and e(d)
// with Wikipedia as the reference. This paired test is used only for evaluation.
// Writes research/real/results.md, research/real/model_weights.json and extension/spoiler_model.js (fitted on all shows).
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { buildLegacy, legacyScore } from "../progress/legacy_scorer.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const Core = createRequire(import.meta.url)(path.join(repo, "extension/spoiler_core.js"));
const catalog = JSON.parse(fs.readFileSync(path.join(repo, "extension/episode_catalog.json"), "utf8"));
const units = fs.readFileSync(path.join(repo, "data/reddit/units.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l))
  .filter((u) => catalog.shows[u.show] && u.episode < catalog.shows[u.show].episodes.at(-1).number);   // need at least one later episode
const fan = JSON.parse(fs.readFileSync(path.join(repo, "data/reddit/fan_text.json"), "utf8"));
const TOP_K = 400;
const shows = [...new Set(units.map((u) => u.show))].sort();
// Shows with too few spoiler-tagged passages give meaningless held-out scores; they are still used for training.
const MIN_SPOILERS = 30;
const evalShows = shows.filter((s) => units.filter((u) => u.show === s && u.label).length >= MIN_SPOILERS);

// ------------------------------------------------------------------ T: spoiler-language Naive Bayes
const styleTokens = Core.styleTokens;
function trainNB(rows, alpha = 1, minCount = 3) {
  const c = [new Map(), new Map()], tot = [0, 0], df = new Map();
  for (const u of rows) {
    const toks = styleTokens(u.text);
    for (const t of toks) { c[u.label].set(t, (c[u.label].get(t) || 0) + 1); tot[u.label]++; }
    for (const t of new Set(toks)) df.set(t, (df.get(t) || 0) + 1);
  }
  const vocab = [...df].filter(([, n]) => n >= minCount).map(([t]) => t);
  const V = vocab.length, w = new Map();
  for (const t of vocab) w.set(t, Math.log(((c[1].get(t) || 0) + alpha) / (tot[1] + alpha * V)) - Math.log(((c[0].get(t) || 0) + alpha) / (tot[0] + alpha * V)));
  return Object.fromEntries(w);
}
// ------------------------------------------------------------------ F and Q: episode models
function fanComments(show, number) { return fan[show]?.[String(number)] || []; }
// Top-K content words of an episode's fan comments, as counts: the form the extension ships.
const fanTopTerms = (show, number) => Core.topTerms(fanComments(show, number), TOP_K);
  // Distinctive terms per episode, chosen by TF-IDF: score(w, e) = c(w, e) * log(N / df(w)), where N is the number of
  // episodes and df(w) the number of episodes whose comments use w. Keeps the k best words per episode with their
  // raw counts. episodes: { episode: [texts] } -> { episode: { word: count } }.
function distinctiveTerms(episodes, k) {
  const counts = {}, df = new Map();
  for (const [e, texts] of Object.entries(episodes)) {
    const m = new Map();
    for (const text of texts) for (const w of Core.tokenize(text)) m.set(w, (m.get(w) || 0) + 1);
    counts[e] = m;
    for (const w of m.keys()) df.set(w, (df.get(w) || 0) + 1);
  }
  const N = Object.keys(counts).length, out = {};
  for (const [e, m] of Object.entries(counts)) {
    out[e] = Object.fromEntries([...m].map(([w, c]) => [w, c, c * Math.log(N / df.get(w))])
      .filter((x) => x[2] > 0).sort((a, b) => b[2] - a[2] || (a[0] < b[0] ? -1 : 1)).slice(0, k).map(([w, c]) => [w, c]));
  }
  return out;
  }
const distinctCache = new Map();
const fanDistinctive = (show, number, k) => {
  const key = show + "|" + k;
  if (!distinctCache.has(key)) distinctCache.set(key, distinctiveTerms(fan[show] || {}, k));
  return distinctCache.get(key)[String(number)];
};
const indexCache = new Map();
function showIndex(show, mode) {
  const key = show + "|" + mode;
  if (!indexCache.has(key)) {
    const episodes = catalog.shows[show].episodes.map((e) => ({
      number: e.number,
      text: Core.episodeText(e) + (mode === "full" ? "\n" + fanComments(show, e.number).join("\n") : ""),
      terms: mode === "top" ? fanTopTerms(show, e.number) : mode.startsWith("tfidf") ? fanDistinctive(show, e.number, Number(mode.slice(5))) : undefined,
    }));
    indexCache.set(key, Core.buildIndex(episodes, { aliases: catalog.shows[show].nicknames || {} }));
  }
  return indexCache.get(key);
}
const queryLikelihood = (index, text, tau) => Core.queryOdds(text, index, tau);
// Nearest-episode retrieval: TF-IDF cosine to each episode; best future match minus best past match.
const tfidfCache = new Map();
function nearestEpisode(index, text, tau) {
  if (!tfidfCache.has(index)) {
    const N = index.numbers.length, df = new Map();
    for (const m of index.counts) for (const w of m.keys()) df.set(w, (df.get(w) || 0) + 1);
    const idf = (w) => Math.log((N + 1) / ((df.get(w) || 0) + 1)) + 1;
    const docs = index.counts.map((m) => { const v = new Map(); let n = 0; for (const [w, c] of m) { const x = (1 + Math.log(c)) * idf(w); v.set(w, x); n += x * x; } return { v, n: Math.sqrt(n) || 1 }; });
    tfidfCache.set(index, { idf, docs });
  }
  const { idf, docs } = tfidfCache.get(index);
  const q = new Map(); for (const w of Core.tokenize(index.expand(text))) q.set(w, (q.get(w) || 0) + 1);
  let qn = 0; const qv = [...q].map(([w, c]) => { const x = (1 + Math.log(c)) * idf(w); qn += x * x; return [w, x]; }); qn = Math.sqrt(qn) || 1;
  let fut = 0, past = 0;
  index.numbers.forEach((n, k) => { let d = 0; for (const [w, x] of qv) d += x * (docs[k].v.get(w) || 0); const c = d / (qn * docs[k].n); if (n > tau) fut = Math.max(fut, c); else past = Math.max(past, c); });
  return fut - past;
}
const legacyCache = new Map();
function legacy(show, text, tau) {
  if (!legacyCache.has(show)) legacyCache.set(show, buildLegacy(catalog.shows[show].episodes.filter((e) => e.texts.reddit).map((e) => ({ number: e.number, text: e.texts.reddit }))));
  return legacyScore(text, legacyCache.get(show), tau).score;
}

// The extension's current fallback classifier (extension/model.js: TF-IDF + logistic regression on IMDb reviews).
const imdbSrc = fs.readFileSync(path.join(repo, "extension/model.js"), "utf8");
const IMDB = JSON.parse(imdbSrc.slice(imdbSrc.indexOf("{"), imdbSrc.lastIndexOf("}") + 1));
IMDB.lookup = new Map(IMDB.vocabulary.map((t, i) => [t, i]));
function imdbScore(text) {
  const words = String(text).toLocaleLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || [];
  const counts = new Map();
  for (const w of words) counts.set(w, (counts.get(w) || 0) + 1);
  for (let i = 0; i + 1 < words.length; i++) { const t = words[i] + " " + words[i + 1]; counts.set(t, (counts.get(t) || 0) + 1); }
  let norm = 0, score = IMDB.bias; const vec = [];
  for (const [t, c] of counts) { const i = IMDB.lookup.get(t); if (i === undefined) continue; const v = c * IMDB.idf[i]; vec.push([i, v]); norm += v * v; }
  norm = Math.sqrt(norm) || 1;
  for (const [i, v] of vec) score += IMDB.weights[i] * v / norm;
  return score;
}

// ------------------------------------------------------------------ features per passage
function temporalEvidence(d, index, tau, options) {
  const { score, known } = Core.spoil(d, index, tau, options);
  return { score, known, match: known ? Core.plotMatch(d, index, tau, options) : 0 };
}

console.log(`${units.length} passages, ${shows.length} shows`);
for (const u of units) {
  const tau = u.episode;
  u.timeline = temporalEvidence(u.text, showIndex(u.show, "none"), tau);
  u.F_sum = u.timeline.score;
  u.F_fan = Core.spoil(u.text, showIndex(u.show, "full"), tau).score;
  u.F_top = Core.spoil(u.text, showIndex(u.show, "top"), tau).score;
  u.F_cal = u.F_top - Core.threshold(showIndex(u.show, "top"), tau);   // distance above this viewer's calibrated threshold
  u.Fi_top = Core.spoil(u.text, showIndex(u.show, "top"), tau, { idf: true }).score;
  u.Fi_sum = Core.spoil(u.text, showIndex(u.show, "none"), tau, { idf: true }).score;
  u.Q_fan = queryLikelihood(showIndex(u.show, "full"), u.text, tau);
  u.Q_sum = queryLikelihood(showIndex(u.show, "none"), u.text, tau);
  u.Q_top = queryLikelihood(showIndex(u.show, "top"), u.text, tau);
  u.N_top = nearestEpisode(showIndex(u.show, "top"), u.text, tau);
  u.U_top = Core.firstMentionRate(u.text, showIndex(u.show, "top"), tau);
  u.F_tf400 = Core.spoil(u.text, showIndex(u.show, "tfidf400"), tau).score;
  u.F_tf1000 = Core.spoil(u.text, showIndex(u.show, "tfidf1000"), tau).score;
  u.legacy = legacy(u.show, u.text, tau);
  u.imdb = imdbScore(u.text);
}
console.log("episode features done");

// Plot sentences: summary sentences of every episode, for viewers at 25/50/75% of each show. A sentence is a spoiler
// when its episode is after tau. Its own episode is held out of the models (lengths fixed, see SpoilerCore.spoil),
// so this tests "does the model know past plot from future plot", which Reddit spoiler tags barely cover:
// there, safe comments are mostly reactions.
const PLOT_PER_EPISODE = 4;
function samplePlotSentences(summary) {
  const sentences = Core.splitSentences(summary, 40);
  const step = Math.max(1, Math.floor(sentences.length / PLOT_PER_EPISODE));
  return sentences.filter((_, i) => i % step === 0).slice(0, PLOT_PER_EPISODE);
}

const plot = [];
for (const show of shows) {
  const eps = catalog.shows[show].episodes;
  const index = showIndex(show, "top"), indexSum = showIndex(show, "none");
  for (const q of [0.25, 0.5, 0.75]) {
    const tau = eps[Math.floor(q * (eps.length - 1))].number;
    eps.forEach((e) => {
      const k = index.numbers.indexOf(e.number);
      for (const text of samplePlotSentences(Core.episodeText(e))) {
        const timeline = temporalEvidence(text, indexSum, tau, { exclude: k });
        plot.push({ show, tau, text, label: e.number > tau ? 1 : 0, timeline,
          F_top: Core.spoil(text, index, tau, { exclude: k }).score, F_sum: timeline.score,
          Fi_top: Core.spoil(text, index, tau, { exclude: k, idf: true }).score, Fi_sum: Core.spoil(text, indexSum, tau, { exclude: k, idf: true }).score,
          F_cal: Core.spoil(text, index, tau, { exclude: k }).score - Core.threshold(index, tau),
          Q_top: Core.queryOdds(text, index, tau, 500, k), Q_sum: Core.queryOdds(text, indexSum, tau, 500, k) });
      }
    });
  }
}
console.log(`${plot.length} plot sentences`);

function pairedPlotSentences(show, weights) {
  const series = catalog.shows[show];
  const episodes = series.episodes.map((e) => ({ number: e.number, text: e.texts.wikipedia || "" }));
  const index = Core.buildIndex(episodes, { aliases: series.nicknames || {} });
  const normalize = (text) => Core.styleTokens(text).join(" ");
  const referenceSentences = new Set(episodes.flatMap((e) => Core.splitSentences(e.text).map(normalize)));
  const pairs = [];
  for (const e of series.episodes) {
    if (!e.texts.wikipedia || !e.texts.reddit || e.number === episodes.at(-1).number) continue;
    for (const d of samplePlotSentences(e.texts.reddit)) {
      if (referenceSentences.has(normalize(d))) continue;
      pairs.push({
        tone: Core.languageEvidence(d, weights),
        before: temporalEvidence(d, index, e.number - 1),
        after: temporalEvidence(d, index, e.number),
      });
    }
  }
  return pairs;
}


// ------------------------------------------------------------------ logistic regression (2-3 features, explainable)
function fitLR(X, y, { l2 = 1e-3, iters = 300 } = {}) {
  const d = X[0].length, mean = Array(d).fill(0), sd = Array(d).fill(0);
  for (const x of X) x.forEach((v, j) => (mean[j] += v / X.length));
  for (const x of X) x.forEach((v, j) => (sd[j] += (v - mean[j]) ** 2 / X.length));
  sd.forEach((v, j) => (sd[j] = Math.sqrt(v) || 1));
  const Z = X.map((x) => x.map((v, j) => (v - mean[j]) / sd[j]));
  let w = Array(d).fill(0), b = 0;
  for (let it = 0; it < iters; it++) {                     // Newton's method would also do; plain gradient descent is enough here
    const g = Array(d).fill(0); let gb = 0;
    Z.forEach((z, i) => { const p = 1 / (1 + Math.exp(-(b + z.reduce((s, v, j) => s + v * w[j], 0)))); const e = p - y[i]; gb += e; z.forEach((v, j) => (g[j] += e * v)); });
    w = w.map((v, j) => v - 0.5 * (g[j] / Z.length + l2 * v)); b -= 0.5 * gb / Z.length;
  }
  // back to the original feature scale: P = sigma(b0 + sum_j beta_j x_j)
  const beta = w.map((v, j) => v / sd[j]);
  const b0 = b - beta.reduce((s, v, j) => s + v * mean[j], 0);
  return { b0, beta, predict: (x) => 1 / (1 + Math.exp(-(b0 + x.reduce((s, v, j) => s + v * beta[j], 0)))) };
}

// ------------------------------------------------------------------ metrics
const auc = (y, s) => Core.auc(s.filter((_, i) => y[i]), s.filter((_, i) => !y[i]));
function ap(y, s) { const o = s.map((v, i) => [v, y[i]]).sort((a, b) => b[0] - a[0]); let h = 0, t = 0; o.forEach(([, l], k) => { if (l) { h++; t += h / (k + 1); } }); return t / Math.max(1, h); }
function bestF1Threshold(y, s) {
  const o = s.map((v, i) => [v, y[i]]).sort((a, b) => b[0] - a[0]); const P = y.reduce((a, b) => a + b, 0);
  let tp = 0, best = -1, t = Infinity;
  o.forEach(([v, l], k) => { tp += l; const f = (2 * tp) / (k + 1 + P); if (f > best && (k + 1 === o.length || o[k + 1][0] !== v)) { best = f; t = k + 1 < o.length ? (v + o[k + 1][0]) / 2 : v - 1e-9; } });
  return t;
}
function prf(y, s, t) {
  let tp = 0, fp = 0, fn = 0; s.forEach((v, i) => { if (v > t) { if (y[i]) tp++; else fp++; } else if (y[i]) fn++; });
  const p = tp / Math.max(1, tp + fp), r = tp / Math.max(1, tp + fn); return { p, r, f1: p + r ? (2 * p * r) / (p + r) : 0 };
}

// Read FPR at a common recall from the held-out ROC curve, interpolating across score ties.
function pastFlagRateAtRecall(labels, scores, recall) {
  const positives = labels.filter(Boolean).length;
  const target = positives * recall;
  const ordered = scores.map((score, i) => [score, labels[i]]).sort((a, b) => b[0] - a[0]);
  let tp = 0;
  let fp = 0;
  for (let i = 0; i < ordered.length;) {
    let nextTp = tp;
    const score = ordered[i][0];
    let end = i;
    while (end < ordered.length && ordered[end][0] === score) {
      nextTp += ordered[end][1];
      end++;
    }
    const nextFp = fp + end - i - (nextTp - tp);
    if (nextTp >= target) {
      const fraction = (target - tp) / (nextTp - tp);
      return (fp + fraction * (nextFp - fp)) / (labels.length - positives);
    }
    tp = nextTp;
    fp = nextFp;
    i = end;
  }
  return NaN;
}

function fitRevisedModel(story, train, plotTrain, { useMatch = true } = {}) {
  const inputs = (u) => {
    const F = Core.weightedFutureScore(u.timeline);
    return useMatch ? [F, u.timeline.match] : [F];
  };
  const future = fitLR(plotTrain.map(inputs), plotTrain.map((u) => u.label));
  const model = {
    version: 3, a0: story.b0, a1: story.beta[0], b0: future.b0, b1: future.beta[0], b2: future.beta[1] ?? 0,
  };
  const rows = train.concat(plotTrain);
  model.threshold = Math.max(0, bestF1Threshold(rows.map((u) => u.label), rows.map((u) => Core.scoreEvidence(u.Ttr, u.timeline, model))));
  model.textOnlyThreshold = Math.max(0, bestF1Threshold(train.map((u) => u.label), train.map((u) => Core.scoreEvidence(u.Ttr, null, model))));
  return model;
}

const BASELINE = "Product: sigma(a0 + a1 T) * sigma(b0 + b1 F_sum)";
const MATCHED_RECALL = 0.77;
const modelComparison = new Map();
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

function compareModels(held, train, test, plotTrain, plotTest, pairs, story, baselineFuture, baselineThreshold) {
  const baseline = { a0: story.b0, a1: story.beta[0], b0: baselineFuture.b0, b1: baselineFuture.beta[0], threshold: baselineThreshold };
  const baselineScore = (tone, timeline) => Core.spoilerProbability(tone.score, timeline.score, baseline);
  const variants = [
    { name: "Slides baseline T × F", model: baseline, score: baselineScore },
    { name: "Evidence guards and F_tilde", model: fitRevisedModel(story, train, plotTrain, { useMatch: false }), score: Core.scoreEvidence },
    { name: "Evidence guards, F_tilde and G (ships)", model: fitRevisedModel(story, train, plotTrain), score: Core.scoreEvidence },
  ];
  for (const { name, model, score } of variants) {
    const yR = test.map((u) => u.label);
    const yP = plotTest.map((u) => u.label);
    const r = test.map((u) => score(u.T, u.timeline, model));
    const p = plotTest.map((u) => score(u.T, u.timeline, model));
    const rate = (labels, scores, label) => mean(scores.filter((_, i) => labels[i] === label).map((v) => Number(v > model.threshold)));
    const before = pairs.map((u) => score(u.tone, u.before, model));
    const after = pairs.map((u) => score(u.tone, u.after, model));
    const fold = {
      held, model, rAuc: auc(yR, r), pAuc: auc(yP, p), rRecall: rate(yR, r, 1), rFpr: rate(yR, r, 0),
      pRecall: rate(yP, p, 1), pFpr: rate(yP, p, 0), pFprMatched: pastFlagRateAtRecall(yP, p, MATCHED_RECALL),
      pairedCount: pairs.length,
      pairedOrder: mean(before.map((v, i) => Number(v > after[i]))),
      pairedMask: mean(before.map((v, i) => Number(v > model.threshold && after[i] <= model.threshold))),
    };
    if (!modelComparison.has(name)) modelComparison.set(name, []);
    modelComparison.get(name).push(fold);
  }
}

// ------------------------------------------------------------------ two tests: Reddit spoiler tags (R) and plot sentences (P)
const both = {};
function featuresOf(u, keys, part) {
  const T = (part === "test" ? u.T : u.Ttr).score;
  return [T, ...keys.map((key) => key === "TxF" ? T * u.F_top : u[key])];
}
const twoTestModels = [
  ["T only", null],
  ["F_top only", null],
  ["L: T + F_top, fitted on Reddit only", { keys: ["F_top"], data: "R" }],
  ["L: T + F_top, fitted on Reddit + plot sentences", { keys: ["F_top"], data: "RP" }],
  ["L: T + F_top + T*F_top, fitted on Reddit + plot sentences", { keys: ["F_top", "TxF"], data: "RP" }],
  ["L: T + F_sum, fitted on Reddit + plot sentences", { keys: ["F_sum"], data: "RP" }],
  ["L: T + F_top + F_sum, fitted on Reddit only", { keys: ["F_top", "F_sum"], data: "R" }],
  ["Product: sigma(a0 + a1 T) * sigma(b0 + b1 F_top + b2 F_sum)", { product: ["F_top", "F_sum"] }],
  [BASELINE, { product: ["F_sum"] }],
  ["Product: sigma(a0 + a1 T) * sigma(b0 + b1 F_top)", { product: ["F_top"] }],
  ["L: T + Fi_top, fitted on Reddit + plot sentences", { keys: ["Fi_top"], data: "RP" }],
  ["L: T + Fi_top + Fi_sum, fitted on Reddit + plot sentences", { keys: ["Fi_top", "Fi_sum"], data: "RP" }],
  ["L: T + F_cal, fitted on Reddit + plot sentences", { keys: ["F_cal"], data: "RP" }],
  ["L: T + Q_top + Q_sum, fitted on Reddit + plot sentences", { keys: ["Q_top", "Q_sum"], data: "RP" }],
  ["L: T + F_top + F_sum, fitted on Reddit + plot sentences", { keys: ["F_top", "F_sum"], data: "RP" }],
];
function twoTests(held, train, test, pairs) {
  const plotTest = plot.filter((u) => u.show === held), plotTrain = plot.filter((u) => u.show !== held);
  const A = fitLR(train.map((u) => [u.Ttr.score]), train.map((u) => u.label));
  for (const [name, spec] of twoTestModels) {
    let fR, fP;
    if (!spec) {
      const signal = name.startsWith("T") ? (u) => u.T.score : (u) => u.F_top;
      fR = test.map(signal); fP = plotTest.map(signal);
    } else if (spec.product) {
      // Two questions, each fitted on the data that answers it:
      //   "is it about the story?"  sigma(a0 + a1 T)               fitted on Reddit (spoiler-tagged vs other comments)
      //   "is that story after tau?" sigma(b0 + b1 F_top + ...)     fitted on plot sentences (future vs past episodes)
      const B = fitLR(plotTrain.map((u) => spec.product.map((k) => u[k])), plotTrain.map((u) => u.label));
      const score = (u, part) => A.predict([(part === "test" ? u.T : u.Ttr).score]) * B.predict(spec.product.map((k) => u[k]));
      fR = test.map((u) => score(u, "test")); fP = plotTest.map((u) => score(u, "test"));
      const rows = train.concat(plotTrain);
      const t = bestF1Threshold(rows.map((u) => u.label), rows.map((u) => score(u, "train")));
      if (name === BASELINE) compareModels(held, train, test, plotTrain, plotTest, pairs, A, B, t);
      const rate = (us, fs, lab) => { const idx = us.map((u, i) => i).filter((i) => us[i].label === lab); return idx.filter((i) => fs[i] > t).length / idx.length; };
      ((both[name] ||= {}).rates ||= []).push({ rTPR: rate(test, fR, 1), rFPR: rate(test, fR, 0), pTPR: rate(plotTest, fP, 1), pFPR: rate(plotTest, fP, 0) });
    } else {
      const rows = spec.data === "R" ? train : train.concat(plotTrain);
      const lr = fitLR(rows.map((u) => featuresOf(u, spec.keys, "train")), rows.map((u) => u.label));
      fR = test.map((u) => lr.predict(featuresOf(u, spec.keys, "test")));
      fP = plotTest.map((u) => lr.predict(featuresOf(u, spec.keys, "test")));
      both[name] ||= {};
      const t = bestF1Threshold(rows.map((u) => u.label), rows.map((u) => lr.predict(featuresOf(u, spec.keys, "train"))));
      const rate = (us, fs, lab) => { const idx = us.map((u, i) => i).filter((i) => us[i].label === lab); return idx.filter((i) => fs[i] > t).length / idx.length; };
      (both[name].rates ||= []).push({ rTPR: rate(test, fR, 1), rFPR: rate(test, fR, 0), pTPR: rate(plotTest, fP, 1), pFPR: rate(plotTest, fP, 0) });
    }
    ((both[name] ||= {}).R ||= []).push(auc(test.map((u) => u.label), fR));
    (both[name].P ||= []).push(auc(plotTest.map((u) => u.label), fP));
  }
}

// ------------------------------------------------------------------ leave-one-show-out
const signals = {
  "IMDb classifier (legacy fallback, model.js)": (u) => u.imdb,
  "0.2.0 scorer (summaries)": (u) => u.legacy,
  "F_sum: core LM, summaries": (u) => u.F_sum,
  "F_fan: core LM, summaries + fan comments": (u) => u.F_fan,
  [`F_top: core LM, summaries + top-${TOP_K} fan terms`]: (u) => u.F_top,
  "F_cal: F_top minus calibrated threshold delta(tau)": (u) => u.F_cal,
  "F_tf400: core LM, summaries + 400 TF-IDF-selected fan terms": (u) => u.F_tf400,
  "F_tf1000: core LM, summaries + 1000 TF-IDF-selected fan terms": (u) => u.F_tf1000,
  "Q_sum: query likelihood, summaries": (u) => u.Q_sum,
  "Q_fan: query likelihood, summaries + fan comments": (u) => u.Q_fan,
  [`Q_top: query likelihood, summaries + top-${TOP_K} fan terms`]: (u) => u.Q_top,
  [`N_top: nearest episode (TF-IDF cosine), summaries + top-${TOP_K} fan terms`]: (u) => u.N_top,
  [`U_top: first-mention rate, summaries + top-${TOP_K} fan terms`]: (u) => u.U_top,
};
const results = {}; const add = (name, show, y, s, t) => ((results[name] ||= {})[show] = { auc: auc(y, s), ap: ap(y, s), n: y.length, pos: y.reduce((a, b) => a + b, 0), ...(t !== undefined ? prf(y, s, t) : {}) });
for (const held of evalShows) {
  const test = units.filter((u) => u.show === held), train = units.filter((u) => u.show !== held);
  const y = test.map((u) => u.label), ytr = train.map((u) => u.label);
  // T on the held-out show: NB trained on all other shows.
  const nb = trainNB(train);
  test.forEach((u) => (u.T = Core.languageEvidence(u.text, nb)));
  // T on the training shows, out-of-show (each training show scored by an NB that excludes it), for fitting the combiner.
  for (const g of shows.filter((s) => s !== held)) {
    const nbg = trainNB(train.filter((u) => u.show !== g));
    train.filter((u) => u.show === g).forEach((u) => (u.Ttr = Core.languageEvidence(u.text, nbg)));
    plot.filter((u) => u.show === g).forEach((u) => (u.Ttr = Core.languageEvidence(u.text, nbg)));
  }
  plot.filter((u) => u.show === held).forEach((u) => (u.T = Core.languageEvidence(u.text, nb)));
  twoTests(held, train, test, pairedPlotSentences(held, nb));
  for (const [name, f] of Object.entries(signals)) add(name, held, y, test.map(f), bestF1Threshold(ytr, train.map(f)));
  add("T: spoiler-language Naive Bayes", held, y, test.map((u) => u.T.score), bestF1Threshold(ytr, train.map((u) => u.Ttr.score)));
  for (const [name, fk] of [["L: sigma(b0 + b1 T + b2 F_top)", "F_top"], ["L: sigma(b0 + b1 T + b2 F_fan)", "F_fan"], ["L: sigma(b0 + b1 T + b2 Q_fan)", "Q_fan"], ["L: sigma(b0 + b1 T + b2 Q_top)", "Q_top"], ["L: sigma(b0 + b1 T + b2 N_top)", "N_top"], ["L: sigma(b0 + b1 T + b2 U_top)", "U_top"], ["L: sigma(b0 + b1 T + b2 Q_top + b3 U_top)", ["Q_top", "U_top"]], ["L: sigma(b0 + b1 T + b2 F_sum)", "F_sum"], ["L: sigma(b0 + b1 T + b2 F_cal)", "F_cal"], ["L: sigma(b0 + b1 T + b2 F_tf400)", "F_tf400"], ["L: sigma(b0 + b1 T + b2 F_tf1000)", "F_tf1000"]]) {
    const keys = [].concat(fk);
    const lr = fitLR(train.map((u) => featuresOf(u, keys, "train")), ytr);
    const strain = train.map((u) => lr.predict(featuresOf(u, keys, "train")));
    add(name, held, y, test.map((u) => lr.predict(featuresOf(u, keys, "test"))), bestF1Threshold(ytr, strain));
  }
  process.stdout.write(held + " ");
}
console.log();

// P-test ROC-AUC of each progress signal on its own (mean over evaluation shows).
const plotSignalAuc = {};
for (const key of ["F_top", "F_sum", "Fi_top", "Fi_sum", "F_cal", "Q_top", "Q_sum"])
  plotSignalAuc[key] = evalShows.map((s) => { const us = plot.filter((u) => u.show === s); return auc(us.map((u) => u.label), us.map((u) => u[key])); }).reduce((a, b) => a + b, 0) / evalShows.length;
console.log("P-test AUC per signal:", plotSignalAuc);

// ------------------------------------------------------------------ final model on all shows (what ships)
const nbAll = trainNB(units);
// Generate out-of-show T(d) scores for the mask threshold in the all-show fit.
for (const g of shows) {
  const nbg = trainNB(units.filter((u) => u.show !== g));
  units.filter((u) => u.show === g).forEach((u) => (u.Ttr = Core.languageEvidence(u.text, nbg)));
  plot.filter((u) => u.show === g).forEach((u) => (u.Ttr = Core.languageEvidence(u.text, nbg)));
}
const story = fitLR(units.map((u) => [u.Ttr.score]), units.map((u) => u.label));
const fitted = fitRevisedModel(story, units, plot);
const r4 = (x) => +x.toFixed(4);
const shipped = {
  ...Object.fromEntries(Object.entries(fitted).map(([key, value]) => [key, r4(value)])),
  weights: Object.fromEntries(Object.entries(nbAll).map(([t, v]) => [t, +v.toFixed(2)])),
};
const formula = "P(c | d, tau) = sigma(a0 + a1*T(d)) * sigma(b0 + b1*F_tilde(d, tau) + b2*G(d, tau))";
// For explanation, list only words used often enough to matter (>= 20 passages).
const wordDf = new Map();
for (const u of units) for (const w of new Set(Core.styleTokens(u.text))) wordDf.set(w, (wordDf.get(w) || 0) + 1);
const topTerms = Object.entries(nbAll).filter(([t]) => (wordDf.get(t) || 0) >= 20).sort((a, b) => b[1] - a[1]);
fs.writeFileSync(path.join(here, "model_weights.json"), JSON.stringify({
  formula,
  ...fitted,
  T: "Mean log P(t | c) / P(t | c_bar) over known terms in d, from add-one Naive Bayes on Reddit spoiler tags",
  F: "Mean log P(t | M_>tau) / P(t | M_<=tau) over n_d known terms, with Lidstone smoothing lambda = 0.5",
  F_tilde: "F(d, tau) * n_d / (n_d + 4)",
  G: "Best future minus best past summary-sentence match, with IDF-weighted words and nearby word pairs",
  most_spoiler_like_words: topTerms.slice(0, 40).map(([t, v]) => [t, +v.toFixed(2)]),
  most_safe_words: topTerms.slice(-40).reverse().map(([t, v]) => [t, +v.toFixed(2)]),
}, null, 1));


fs.writeFileSync(path.join(repo, "extension/spoiler_model.js"),
  "// Generated by research/real/experiment.mjs.\n// " + formula + "\n" +
  "// T(d) is the mean of the known per-term log ratios log P(t | c) / P(t | c_bar).\n" +
  "globalThis.SG_SPOILER_MODEL = " + JSON.stringify(shipped) + ";\n");

// ------------------------------------------------------------------ cross-check on the RQ1 implicit-spoiler test set
const rq1Ids = { "Breaking Bad": "breaking_bad", "Game of Thrones": "game_of_thrones", "Better Call Saul": "better_call_saul", "Stranger Things": "stranger_things",
  "Attack on Titan": "attack_on_titan", "Arcane": "arcane", "Demon Slayer": "demon_slayer_kimetsu_no_yaiba" };
const rq1 = fs.readFileSync(path.join(repo, "research/rq1/rq1_synthetic_test.csv"), "utf8").replace(/^\ufeff/, "").trim().split(/\r?\n/).slice(1).map((line) => {
  const cells = []; let cur = "", q = false;
  for (let i = 0; i < line.length; i++) { const c = line[i]; if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; } else if (c === '"') q = true; else if (c === ",") { cells.push(cur); cur = ""; } else cur += c; }
  cells.push(cur); return { show: rq1Ids[cells[1]], tau: Number(cells[2]), text: cells[3], label: Number(cells[4]) };
});
const rq1y = rq1.map((r) => r.label);
const baselineFit = fitLR(plot.map((u) => [u.F_sum]), plot.map((u) => u.label));
const baseline = { a0: shipped.a0, a1: shipped.a1, b0: r4(baselineFit.b0), b1: r4(baselineFit.beta[0]) };
const rq1Baseline = rq1.map((r) => {
  const T = Core.languageScore(r.text, shipped.weights);
  const F = Core.spoil(r.text, showIndex(r.show, "none"), r.tau).score;
  return Core.spoilerProbability(T, F, baseline);
});
const rq1Revised = rq1.map((r) => Core.scorePassage(r.text, showIndex(r.show, "none"), r.tau, shipped));
const rq1Flags = rq1Revised.map((p, i) => [p > shipped.threshold, rq1y[i]]);

// ------------------------------------------------------------------ report
const f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : "–");
const shippedFolds = [...modelComparison.values()].at(-1);
const foldsWithPairs = shippedFolds.filter((fold) => fold.pairedCount > 0);
const percent = (x) => `${(100 * x).toFixed(1)}%`;
const L = ["# Historical v3 results (leave-one-show-out)", "",
  "For supported shows see [v4 results](../transfer/results.md) and [the current scoring equations](../REPORT.md). " +
  "The extension still uses the language component of v3 for unknown shows.", "",
  `Generated by \`node research/real/experiment.mjs\`. ${units.length.toLocaleString()} passages from ${shows.length} shows (${units.filter((u) => u.label).length.toLocaleString()} spoiler-tagged). ` +
  `Each row: train on all other shows, test on one; numbers are means over the ${evalShows.length} held-out shows with at least ${MIN_SPOILERS} spoiler passages ` +
  `(${shows.filter((s) => !evalShows.includes(s)).join(", ") || "none"} only used for training). Threshold for P/R/F1 is the F1-best threshold on the training shows.`, "",
  "| Method | Mean ROC-AUC | Mean PR-AUC | Precision | Recall | F1 |", "|---|---:|---:|---:|---:|---:|"];
const pos = mean(evalShows.map((s) => results["T: spoiler-language Naive Bayes"][s].pos / results["T: spoiler-language Naive Bayes"][s].n));
for (const [name, r] of Object.entries(results)) {
  const v = Object.values(r);
  L.push(`| ${name} | ${f3(mean(v.map((x) => x.auc)))} | ${f3(mean(v.map((x) => x.ap)))} | ${f3(mean(v.map((x) => x.p)))} | ${f3(mean(v.map((x) => x.r)))} | ${f3(mean(v.map((x) => x.f1)))} |`);
}
L.push("", `Chance level: ROC-AUC 0.5, PR-AUC ${pos.toFixed(3)} (share of spoiler passages).`, "",
  "<details><summary>ROC-AUC per held-out show</summary>", "", "| Method | " + evalShows.join(" | ") + " |", "|---|" + "---:|".repeat(evalShows.length),
  ...Object.entries(results).map(([n, r]) => `| ${n} | ` + evalShows.map((s) => f3(r[s]?.auc)).join(" | ") + " |"), "", "</details>", "",
  "## Test R and Test P", "",
  `Test R uses the Reddit labels above. Test P has ${plot.length.toLocaleString()} sentence–cutoff pairs, sampled from up to ${PLOT_PER_EPISODE} summary sentences per episode at the 25%, 50% and 75% cutoffs. ` +
  "A sentence is positive when e(d) > τ. Its own episode is excluded from matching and term counts. " +
  "Test P measures whether the model distinguishes past from future plot. Test R’s untagged controls predominantly cover reactions.", "",
  "| Model | R | P | mean | R: spoilers flagged | R: safe flagged | P: future plot flagged | P: past plot flagged |", "|---|---:|---:|---:|---:|---:|---:|---:|",
  ...Object.entries(both).map(([n, r]) => `| ${n} | ${f3(mean(r.R))} | ${f3(mean(r.P))} | ${f3((mean(r.R) + mean(r.P)) / 2)} | ` +
    (r.rates ? ["rTPR", "rFPR", "pTPR", "pFPR"].map((k) => f3(mean(r.rates.map((x) => x[k])))).join(" | ") : "– | – | – | –") + " |"), "",
  "## Effect of weighting F and matching plot sentences", "",
  "The three rows share the same T(d). The last two require recognized terms in both vocabularies. " +
  "The last row adds G(d, τ), which compares matches to individual summary sentences and gives extra weight to nearby word pairs. " +
  "Mask rates use the F1-maximizing threshold from each fold’s training shows. The last column reads the held-out ROC curve at equal future-plot recall as a diagnostic.", "",
  "| Model | R AUC | R tagged flagged | R untagged flagged | P AUC | P future flagged | P past flagged | P past flagged at 77% future recall |",
  "|---|---:|---:|---:|---:|---:|---:|---:|",
  ...Array.from(modelComparison, ([name, folds]) => `| ${name} | ` +
    ["rAuc", "rRecall", "rFpr", "pAuc", "pRecall", "pFpr", "pFprMatched"].map((key) => f3(mean(folds.map((w) => w[key])))).join(" | ") + " |"), "",
  "## Paired cutoffs with a different summary source", "",
  `Each of ${foldsWithPairs.reduce((n, w) => n + w.pairedCount, 0).toLocaleString()} Reddit summary sentences across ${foldsWithPairs.length} held-out shows is scored twice, at τ = e(d) − 1 and τ = e(d). ` +
  "The reference is Wikipedia. The test skips exact normalized sentence overlaps and final episodes. " +
  "The same fold’s fitted model and threshold are used for both cutoffs.", "",
  "| Model | Score drops at e(d) | Masked before e(d) and visible at e(d) |",
  "|---|---:|---:|",
  ...Array.from(modelComparison, ([name, folds]) => {
    const tested = folds.filter((w) => w.pairedCount > 0);
    return `| ${name} | ${percent(mean(tested.map((w) => w.pairedOrder)))} | ${percent(mean(tested.map((w) => w.pairedMask)))} |`;
  }), "",
  "## Final model fitted on all shows", "",
  "```", formula,
  `a0 = ${shipped.a0}, a1 = ${shipped.a1}, b0 = ${shipped.b0}, b1 = ${shipped.b1}, b2 = ${shipped.b2}`,
  `mask when P > ${shipped.threshold}, subject to the evidence and cutoff checks`,
  `unknown show: mask when sigma(a0 + a1*T(d)) > ${shipped.textOnlyThreshold} with at least one known term`, "```", "",
  "| Held-out show | a0 | a1 (T) | b0 | b1 (F_tilde) | b2 (G) | threshold |",
  "|---|---:|---:|---:|---:|---:|---:|",
  ...shippedFolds.map(({ held, model }) => `| ${held} | ${[model.a0, model.a1, model.b0, model.b1, model.b2, model.threshold].map(f3).join(" | ")} |`), "",
  `The ${rq1.length}-row authored RQ1 implicit-spoiler set was used as a stress test. ` +
  `ROC-AUC is ${f3(auc(rq1y, rq1Baseline))} for the baseline and ${f3(auc(rq1y, rq1Revised))} for the revised model. At its original threshold the revised model flags ` +
  `${rq1Flags.filter(([f, y]) => f && y).length}/${rq1y.filter(Boolean).length} spoilers and ${rq1Flags.filter(([f, y]) => f && !y).length}/${rq1y.filter((y) => !y).length} safe rows.`, "",
  "Terms with the highest spoiler-language weight log P(t | c) / P(t | c_bar) among those used in at least 20 passages include " + topTerms.slice(0, 25).map(([t, v]) => `${t} (${v.toFixed(2)})`).join(", ") + ".", "",
  "The lowest weights in that vocabulary include " + topTerms.slice(-15).reverse().map(([t, v]) => `${t} (${v.toFixed(2)})`).join(", ") + ".");
fs.writeFileSync(path.join(here, "results.md"), L.join("\n") + "\n");
console.log(L.join("\n"));
