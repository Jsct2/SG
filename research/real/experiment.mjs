// Experiments on the real Reddit spoiler dataset (research/real/build_dataset.py).
//
//   node research/real/experiment.mjs
//
// Every passage comes from the discussion thread of episode E, so the reader's progress is tau = E.
// Evaluation is leave-one-show-out: anything learned (word weights, combination weights, thresholds) is
// trained on the other shows and applied to the held-out show, which mimics adding a new show.
//
// Signals compared (each is a single, explainable number per passage):
//   T  spoiler language   (1/|s|) sum_w log P(w | spoiler) / P(w | safe), multinomial Naive Bayes over words, add-1 smoothing,
//                          trained on spoiler-tagged vs untagged passages of the other shows
//   F  future evidence     SpoilerCore past/future language-model score (extension/spoiler_core.js)
//        F_sum: episode models from summaries only (current extension)
//        F_fan: summaries + fan comments of each episode's thread (model half only)
//        F_top: fan comments reduced to the top-K terms per episode; F_tf*: TF-IDF-selected terms; Fi_*: IDF-weighted mean
//   Q  query likelihood    log [ sum_{e>tau} P(e|s) / sum_{e<=tau} P(e|s) ],  P(e|s) ∝ prod_w P(w | theta_e),
//                          Dirichlet-smoothed per-episode models (classic IR query likelihood)
//   N  nearest episode     best TF-IDF cosine to a future episode minus best to a past episode
//   U  first-mention rate  share of words first seen after tau
//   U_nov / PN  novelty   share of words / of distinctive word pairs (one summary sentence) the summaries first use
//                          after tau (SpoilerCore.novelty); asks "is it new?" where F asks "which side says it more?"
//   F_sem  semantic match  best cosine to summary sentences after tau minus best before tau (sentence embeddings,
//                          research/real/semantic_scores.py); optional, used when data/semantic/scores.json exists
//   L  logistic combination  P(spoiler) = sigma(b0 + b1 T + b2 F), weights fitted on the other shows
//   Product (ships)        P(spoiler) = sigma(a0 + a1 T) * sigma(c0 + c1 F_sum)
//
// Two tests: R = Reddit passages (spoiler-tagged vs not); P = summary sentences for viewers at 25/50/75% of a show
// (episode after tau vs not, own episode held out). R alone rewards "sounds like plot"; P checks "plot from the future".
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
// T(s) as the extension computes it (weights as a plain object)
const nbScore = (w, text) => Core.languageScore(text, w);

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
console.log(`${units.length} passages, ${shows.length} shows`);
for (const u of units) {
  const tau = u.episode;
  u.F_sum = Core.spoil(u.text, showIndex(u.show, "none"), tau).score;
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
  const nov = Core.novelty(u.text, showIndex(u.show, "none"), tau);
  u.U_nov = nov.U; u.PN = nov.PN;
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
const plot = [];
for (const show of shows) {
  const eps = catalog.shows[show].episodes;
  const index = showIndex(show, "top"), indexSum = showIndex(show, "none");
  for (const q of [0.25, 0.5, 0.75]) {
    const tau = eps[Math.floor(q * (eps.length - 1))].number;
    eps.forEach((e) => {
      const sentences = Core.splitSentences(Core.episodeText(e), 40);
      const step = Math.max(1, Math.floor(sentences.length / PLOT_PER_EPISODE));
      sentences.filter((_, i) => i % step === 0).slice(0, PLOT_PER_EPISODE).forEach((text) => {
        const k = index.numbers.indexOf(e.number);
        const nov = Core.novelty(text, indexSum, tau, { exclude: k });
        plot.push({ show, tau, text, episode: e.number, label: e.number > tau ? 1 : 0, U_nov: nov.U, PN: nov.PN,
          F_top: Core.spoil(text, index, tau, { exclude: k }).score, F_sum: Core.spoil(text, indexSum, tau, { exclude: k }).score,
          Fi_top: Core.spoil(text, index, tau, { exclude: k, idf: true }).score, Fi_sum: Core.spoil(text, indexSum, tau, { exclude: k, idf: true }).score,
          F_cal: Core.spoil(text, index, tau, { exclude: k }).score - Core.threshold(index, tau),
          Q_top: Core.queryOdds(text, index, tau, 500, k), Q_sum: Core.queryOdds(text, indexSum, tau, 500, k) });
      });
    });
  }
}
console.log(`${plot.length} plot sentences`);

// Optional semantic feature. `node research/real/experiment.mjs --dump-semantic` writes the passages to score;
// research/real/semantic_scores.py writes data/semantic/scores.json; the next run picks it up.
const semanticKey = (r) => [r.show, r.tau, r.episode ?? "", r.text].join("\u0001");
const semanticDir = path.join(repo, "data/semantic");
if (process.argv.includes("--dump-semantic")) {
  fs.mkdirSync(semanticDir, { recursive: true });
  fs.writeFileSync(path.join(semanticDir, "input.json"), JSON.stringify({
    units: units.map((u) => ({ key: semanticKey({ ...u, tau: u.episode, episode: "" }), show: u.show, tau: u.episode, text: u.text })),
    plot: plot.map((u) => ({ key: semanticKey(u), show: u.show, tau: u.tau, own: u.episode, text: u.text })),
  }));
  console.log("wrote data/semantic/input.json; run python3 research/real/semantic_scores.py, then this script again");
  process.exit(0);
}
const semanticPath = path.join(semanticDir, "scores.json");
const SEMANTIC = fs.existsSync(semanticPath) ? JSON.parse(fs.readFileSync(semanticPath, "utf8")) : null;
if (SEMANTIC) {
  for (const u of units) u.F_sem = SEMANTIC[semanticKey({ ...u, tau: u.episode, episode: "" })] ?? 0;
  for (const u of plot) u.F_sem = SEMANTIC[semanticKey(u)] ?? 0;
  console.log("semantic scores loaded");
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
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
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

// The model that ships (chosen on the two-test table). FUTURE_KEYS are the "after tau?" features; each must be
// computable in the extension (SpoilerCore.spoilerScore names them F, U and PN).
const FUTURE_KEYS = ["F_sum", "PN"];   // U_nov adds nothing at the same recall (results.md)
const EXTENSION_NAME = { F_sum: "F", U_nov: "U", PN: "PN" };
const productName = (keys) => "Product: sigma(a0 + a1 T) * sigma(c0 + " + keys.map((k, i) => `c${i + 1} ${k}`).join(" + ") + ")";
const FINAL = productName(FUTURE_KEYS);
const BASELINE = productName(["F_sum"]);   // shipped in 0.4.0
// Sensitivity presets, each chosen on the training rows of a fold and reported on the held-out show:
//   strict   catch at least 70% of the spoiler-tagged training comments (never above the balanced threshold)
//   balanced F1-best on Reddit + plot sentences (the 0.4.0 rule)
//   relaxed  mask at most 15% of already-watched training plot sentences (never below the balanced threshold)
const PRESET_TARGETS = { strictRecall: 0.7, relaxedPastPlot: 0.15 };
function presetThresholds(score, rTrain, pTrain, balanced) {
  const desc = (xs) => xs.sort((a, b) => b - a);
  const spoilers = desc(rTrain.filter((u) => u.label).map(score));
  const past = desc(pTrain.filter((u) => !u.label).map(score));
  const strict = spoilers[Math.min(spoilers.length - 1, Math.floor(PRESET_TARGETS.strictRecall * spoilers.length))];
  const relaxed = past[Math.min(past.length - 1, Math.floor(PRESET_TARGETS.relaxedPastPlot * past.length))];
  return { strict: Math.min(strict, balanced), balanced, relaxed: Math.max(relaxed, balanced) };
}
const recentPast = (u) => !u.label && u.tau - u.episode <= 2;   // plot of the episode just watched or the two before
// ------------------------------------------------------------------ two tests: Reddit spoiler tags (R) and plot sentences (P)
const both = {};
const featuresOf = (u, keys, t) => [t === "test" ? u.T : u.Ttr, ...keys.map((k) => (k === "TxF" ? (t === "test" ? u.T : u.Ttr) * u.F_top : u[k]))];
const twoTestModels = [
  ["T only", null],
  ["F_top only", null],
  ["L: T + F_top, fitted on Reddit only", { keys: ["F_top"], data: "R" }],
  ["L: T + F_top, fitted on Reddit + plot sentences", { keys: ["F_top"], data: "RP" }],
  ["L: T + F_top + T*F_top, fitted on Reddit + plot sentences", { keys: ["F_top", "TxF"], data: "RP" }],
  ["L: T + F_sum, fitted on Reddit + plot sentences", { keys: ["F_sum"], data: "RP" }],
  ["L: T + F_top + F_sum, fitted on Reddit only", { keys: ["F_top", "F_sum"], data: "R" }],
  ["Product: sigma(a0 + a1 T) * sigma(c0 + c1 F_top + c2 F_sum)", { product: ["F_top", "F_sum"] }],
  ["Product: sigma(a0 + a1 T) * sigma(c0 + c1 F_sum)", { product: ["F_sum"] }],
  ["Product: sigma(a0 + a1 T) * sigma(c0 + c1 F_top)", { product: ["F_top"] }],
  [productName(["F_sum", "PN"]), { product: ["F_sum", "PN"] }],
  [productName(["F_sum", "U_nov", "PN"]), { product: ["F_sum", "U_nov", "PN"] }],
  ...(SEMANTIC ? [
    [productName(["F_sum", "F_sem"]), { product: ["F_sum", "F_sem"] }],
    [productName(["F_sum", "U_nov", "PN", "F_sem"]), { product: ["F_sum", "U_nov", "PN", "F_sem"] }],
  ] : []),
  ["L: T + Fi_top, fitted on Reddit + plot sentences", { keys: ["Fi_top"], data: "RP" }],
  ["L: T + Fi_top + Fi_sum, fitted on Reddit + plot sentences", { keys: ["Fi_top", "Fi_sum"], data: "RP" }],
  ["L: T + F_cal, fitted on Reddit + plot sentences", { keys: ["F_cal"], data: "RP" }],
  ["L: T + Q_top + Q_sum, fitted on Reddit + plot sentences", { keys: ["Q_top", "Q_sum"], data: "RP" }],
  ["L: T + F_top + F_sum, fitted on Reddit + plot sentences", { keys: ["F_top", "F_sum"], data: "RP" }],
];
function twoTests(held, train, test) {
  const plotTest = plot.filter((u) => u.show === held), plotTrain = plot.filter((u) => u.show !== held);
  for (const [name, spec] of twoTestModels) {
    let fR, fP;
    if (!spec) {
      const key = name.startsWith("T") ? "T" : "F_top";
      fR = test.map((u) => u[key]); fP = plotTest.map((u) => u[key]);
    } else if (spec.product) {
      // Two questions, each fitted on the data that answers it:
      //   "is it about the story?"  sigma(a0 + a1 T)               fitted on Reddit (spoiler-tagged vs other comments)
      //   "is that story after tau?" sigma(c0 + c1 F_top + ...)     fitted on plot sentences (future vs past episodes)
      const A = fitLR(train.map((u) => [u.Ttr]), train.map((u) => u.label));
      const B = fitLR(plotTrain.map((u) => spec.product.map((k) => u[k])), plotTrain.map((u) => u.label));
      const score = (u, t) => A.predict([t === "test" ? u.T : u.Ttr]) * B.predict(spec.product.map((k) => u[k]));
      fR = test.map((u) => score(u, "test")); fP = plotTest.map((u) => score(u, "test"));
      const rows = train.concat(plotTrain);
      const t = bestF1Threshold(rows.map((u) => u.label), rows.map((u) => score(u, "train")));
      const rateAt = (th) => {
        const share = (us, fs, keep) => { const idx = us.map((u, i) => i).filter((i) => keep(us[i])); return idx.filter((i) => fs[i] > th).length / idx.length; };
        return { rTPR: share(test, fR, (u) => u.label === 1), rFPR: share(test, fR, (u) => u.label === 0), pTPR: share(plotTest, fP, (u) => u.label === 1),
          pFPR: share(plotTest, fP, (u) => u.label === 0), pFPRrecent: share(plotTest, fP, recentPast) };
      };
      ((both[name] ||= {}).rates ||= []).push(rateAt(t));
      (both[name].heldR ||= []).push(...test.map((u, i) => [fR[i], u.label]));
      (both[name].heldP ||= []).push(...plotTest.map((u, i) => [fP[i], u.label, recentPast(u)]));
      const presets = presetThresholds((u) => score(u, "train"), train, plotTrain, t);
      for (const [preset, th] of Object.entries(presets)) ((both[name].presets ||= {})[preset] ||= []).push(rateAt(th));
      (both[name].weights ||= []).push({ held, a: [A.b0, ...A.beta], c: [B.b0, ...B.beta], t, presets });
    } else {
      const rows = spec.data === "R" ? train : train.concat(plotTrain);
      const lr = fitLR(rows.map((u) => featuresOf(u, spec.keys, "train")), rows.map((u) => u.label));
      fR = test.map((u) => lr.predict(featuresOf(u, spec.keys, "test")));
      fP = plotTest.map((u) => lr.predict(featuresOf(u, spec.keys, "test")));
      ((both[name] ||= {}).weights ||= []).push({ held, b0: lr.b0, beta: lr.beta });
      const t = bestF1Threshold(rows.map((u) => u.label), rows.map((u) => lr.predict(featuresOf(u, spec.keys, "train"))));
      const rate = (us, fs, lab) => { const idx = us.map((u, i) => i).filter((i) => us[i].label === lab); return idx.filter((i) => fs[i] > t).length / idx.length; };
      const recent = plotTest.map((u, i) => i).filter((i) => recentPast(plotTest[i]));
      (both[name].rates ||= []).push({ rTPR: rate(test, fR, 1), rFPR: rate(test, fR, 0), pTPR: rate(plotTest, fP, 1), pFPR: rate(plotTest, fP, 0),
        pFPRrecent: recent.filter((i) => fP[i] > t).length / recent.length });
    }
    ((both[name] ||= {}).R ||= []).push(auc(test.map((u) => u.label), fR));
    (both[name].P ||= []).push(auc(plotTest.map((u) => u.label), fP));
  }
}

// ------------------------------------------------------------------ leave-one-show-out
const signals = {
  "IMDb classifier (current fallback, model.js)": (u) => u.imdb,
  "0.2.0 scorer (summaries)": (u) => u.legacy,
  "F_sum: core LM, summaries (current)": (u) => u.F_sum,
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
const weights = {};
for (const held of evalShows) {
  const test = units.filter((u) => u.show === held), train = units.filter((u) => u.show !== held);
  const y = test.map((u) => u.label), ytr = train.map((u) => u.label);
  // T on the held-out show: NB trained on all other shows.
  const nb = trainNB(train);
  test.forEach((u) => (u.T = nbScore(nb, u.text)));
  // T on the training shows, out-of-show (each training show scored by an NB that excludes it), for fitting the combiner.
  for (const g of shows.filter((s) => s !== held)) {
    const nbg = trainNB(train.filter((u) => u.show !== g));
    train.filter((u) => u.show === g).forEach((u) => (u.Ttr = nbScore(nbg, u.text)));
    plot.filter((u) => u.show === g).forEach((u) => (u.Ttr = nbScore(nbg, u.text)));
  }
  plot.filter((u) => u.show === held).forEach((u) => (u.T = nbScore(nb, u.text)));
  twoTests(held, train, test);
  for (const [name, f] of Object.entries(signals)) add(name, held, y, test.map(f), bestF1Threshold(ytr, train.map(f)));
  add("T: spoiler-language Naive Bayes", held, y, test.map((u) => u.T), bestF1Threshold(ytr, train.map((u) => u.Ttr)));
  for (const [name, fk] of [["L: sigma(b0 + b1 T + b2 F_top)", "F_top"], ["L: sigma(b0 + b1 T + b2 F_fan)", "F_fan"], ["L: sigma(b0 + b1 T + b2 Q_fan)", "Q_fan"], ["L: sigma(b0 + b1 T + b2 Q_top)", "Q_top"], ["L: sigma(b0 + b1 T + b2 N_top)", "N_top"], ["L: sigma(b0 + b1 T + b2 U_top)", "U_top"], ["L: sigma(b0 + b1 T + b2 Q_top + b3 U_top)", ["Q_top", "U_top"]], ["L: sigma(b0 + b1 T + b2 F_sum)", "F_sum"], ["L: sigma(b0 + b1 T + b2 F_cal)", "F_cal"], ["L: sigma(b0 + b1 T + b2 F_tf400)", "F_tf400"], ["L: sigma(b0 + b1 T + b2 F_tf1000)", "F_tf1000"]]) {
    const keys = [].concat(fk);
    const lr = fitLR(train.map((u) => [u.Ttr, ...keys.map((k) => u[k])]), ytr);
    const strain = train.map((u) => lr.predict([u.Ttr, ...keys.map((k) => u[k])]));
    add(name, held, y, test.map((u) => lr.predict([u.T, ...keys.map((k) => u[k])])), bestF1Threshold(ytr, strain));
    (weights[name] ||= []).push({ held, b0: lr.b0, beta: lr.beta });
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
for (const g of shows) {
  const nbg = trainNB(units.filter((u) => u.show !== g));
  units.filter((u) => u.show === g).forEach((u) => (u.Ttr = nbScore(nbg, u.text)));
  plot.filter((u) => u.show === g).forEach((u) => (u.Ttr = nbScore(nbg, u.text)));
}
// P(spoiler | s, tau) = sigma(a0 + a1*T(s)) * sigma(c0 + c1*F(s, tau))
//   story factor : fitted on Reddit passages (spoiler-tagged vs not); also the whole rule for unknown shows
//   future factor: fitted on plot sentences (episode after tau vs not), F = SpoilerCore.spoil on the summaries
const story = fitLR(units.map((u) => [u.Ttr]), units.map((u) => u.label));
const future = fitLR(plot.map((u) => FUTURE_KEYS.map((k) => u[k])), plot.map((u) => u.label));
const finalScore = (u, T = u.Ttr) => story.predict([T]) * future.predict(FUTURE_KEYS.map((k) => u[k]));
const allRows = units.concat(plot);
const finalThreshold = bestF1Threshold(allRows.map((u) => u.label), allRows.map((u) => finalScore(u)));
const finalPresets = presetThresholds((u) => finalScore(u), units, plot, finalThreshold);
const textOnlyThreshold = bestF1Threshold(units.map((u) => u.label), units.map((u) => story.predict([u.Ttr])));
// "after tau?" weights under the names the extension uses (SpoilerCore.spoilerScore)
const futureWeights = { bias: future.b0, ...Object.fromEntries(FUTURE_KEYS.map((k, i) => [EXTENSION_NAME[k], future.beta[i]])) };
// Held-out rates of each preset (means over the evaluation shows), shown in the popup next to the setting.
const presetRates = Object.fromEntries(Object.entries(both[FINAL].presets).map(([preset, rs]) => [preset, {
  spoilers: mean(rs.map((x) => x.rTPR)), safe: mean(rs.map((x) => x.rFPR)), futurePlot: mean(rs.map((x) => x.pTPR)), pastPlot: mean(rs.map((x) => x.pFPR)) }]));
// For explanation, list only words used often enough to matter (>= 20 passages).
const wordDf = new Map();
for (const u of units) for (const w of new Set(Core.styleTokens(u.text))) wordDf.set(w, (wordDf.get(w) || 0) + 1);
const topTerms = Object.entries(nbAll).filter(([t]) => (wordDf.get(t) || 0) >= 20).sort((a, b) => b[1] - a[1]);
fs.writeFileSync(path.join(here, "model_weights.json"), JSON.stringify({
  formula: "P(spoiler | s, tau) = sigma(a0 + a1*T(s)) * sigma(bias + sum_k future[k] * x_k(s, tau)), sigma(x) = 1/(1+exp(-x)); unknown show: sigma(a0 + a1*T(s))",
  a0: story.b0, a1: story.beta[0], future: futureWeights, threshold: finalThreshold, presets: finalPresets, presetRates, textOnlyThreshold,
  T: "mean over the passage's words of log P(w|spoiler)/P(w|safe), Naive Bayes add-1, learned from Reddit spoiler tags",
  F: "SpoilerCore.spoil score: mean over words of log P(w|future summaries)/P(w|past summaries), add-0.5 smoothing",
  U: "SpoilerCore.novelty U: share of the passage's known words that the summaries first use after tau",
  PN: "SpoilerCore.novelty PN: share of the passage's known distinctive word pairs first used together (one summary sentence) after tau",
  most_spoiler_like_words: topTerms.slice(0, 40).map(([t, v]) => [t, +v.toFixed(2)]),
  most_safe_words: topTerms.slice(-40).reverse().map(([t, v]) => [t, +v.toFixed(2)]),
}, null, 1));


// The shipped model: NB weights (rounded) + combination weights. Loaded by the extension before progress_guard.js.
const r4 = (x) => +x.toFixed(4);
const shipped = { version: 3, a0: r4(story.b0), a1: r4(story.beta[0]), future: Object.fromEntries(Object.entries(futureWeights).map(([k, v]) => [k, r4(v)])),
  threshold: r4(finalThreshold), presets: Object.fromEntries(Object.entries(finalPresets).map(([k, v]) => [k, r4(v)])),
  presetRates: Object.fromEntries(Object.entries(presetRates).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).map(([m, x]) => [m, +x.toFixed(3)]))])),
  textOnlyThreshold: r4(textOnlyThreshold), weights: Object.fromEntries(Object.entries(nbAll).map(([t, v]) => [t, +v.toFixed(2)])) };
fs.writeFileSync(path.join(repo, "extension/spoiler_model.js"),
  "// Generated by research/real/experiment.mjs.\n// P(spoiler | s, tau) = sigma(a0 + a1*T(s)) * sigma(future.bias + future.F*F + future.U*U + future.PN*PN); flag when P > threshold\n" +
  "// (or presets[sensitivity]). F, U, PN: SpoilerCore.spoil / SpoilerCore.novelty. presetRates: held-out rates per preset (popup).\n" +
  "// Unknown show: P = sigma(a0 + a1*T(s)), flag when P > textOnlyThreshold. weights = per-word log P(w|spoiler)/P(w|safe), T = their mean.\n" +
  "globalThis.SG_SPOILER_MODEL = " + JSON.stringify(shipped) + ";\n");

// ------------------------------------------------------------------ cross-check on the RQ1 implicit-spoiler test set
const rq1Ids = { "Breaking Bad": "breaking_bad", "Game of Thrones": "game_of_thrones", "Better Call Saul": "better_call_saul", "Stranger Things": "stranger_things",
  "Attack on Titan": "attack_on_titan", "Arcane": "arcane", "Demon Slayer": "demon_slayer_kimetsu_no_yaiba" };
const rq1 = fs.readFileSync(path.join(repo, "research/rq1/rq1_synthetic_test.csv"), "utf8").replace(/^\ufeff/, "").trim().split(/\r?\n/).slice(1).map((line) => {
  const cells = []; let cur = "", q = false;
  for (let i = 0; i < line.length; i++) { const c = line[i]; if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; } else if (c === '"') q = true; else if (c === ",") { cells.push(cur); cur = ""; } else cur += c; }
  cells.push(cur); return { show: rq1Ids[cells[1]], tau: Number(cells[2]), text: cells[3], label: Number(cells[4]) };
});
const rq1T = rq1.map((r) => nbScore(nbAll, r.text));
const rq1F = rq1.map((r) => Core.spoil(r.text, showIndex(r.show, "none"), r.tau).score);
const rq1P = rq1.map((r, i) => { const n = Core.novelty(r.text, showIndex(r.show, "none"), r.tau); return finalScore({ F_sum: rq1F[i], U_nov: n.U, PN: n.PN }, rq1T[i]); });
const rq1y = rq1.map((r) => r.label);
const rq1Result = { T: auc(rq1y, rq1T), F: auc(rq1y, rq1F), P: auc(rq1y, rq1P), flagged: rq1P.map((p, i) => [p > finalThreshold, rq1y[i]]) };

// Past-plot masking and safe-comment flagging of each product model at the recall levels of the 0.4.0 model.
function matchedRows() {
  const base = both[BASELINE]?.rates;
  if (!base) return [];
  const futureRecall = mean(base.map((x) => x.pTPR)), spoilerRecall = mean(base.map((x) => x.rTPR));
  const at = (pairs, recall) => { const pos = pairs.filter((x) => x[1] === 1).map((x) => x[0]).sort((a, b) => b - a); return pos[Math.min(pos.length - 1, Math.floor(recall * pos.length))]; };
  return Object.entries(both).filter(([, r]) => r.heldP).map(([n, r]) => {
    const tP = at(r.heldP, futureRecall), tR = at(r.heldR, spoilerRecall);
    const share = (rows, keep, th) => { const k = rows.filter(keep); return k.filter((x) => x[0] > th).length / k.length; };
    return `| ${n} | ${f3(share(r.heldP, (x) => x[1] === 0, tP))} | ${f3(share(r.heldP, (x) => x[2], tP))} | ${f3(share(r.heldR, (x) => x[1] === 0, tR))} |`;
  });
}

// ------------------------------------------------------------------ report
const f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : "–");
const L = ["# Real-data results (leave-one-show-out)", "",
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
  "## Two tests: Reddit spoiler tags (R) and plot sentences (P)", "",
  `R = the Reddit test above. P = ${plot.length.toLocaleString()} summary sentences (${PLOT_PER_EPISODE} per episode), each scored for viewers at 25%, 50% and 75% of its show, ` +
  "labelled spoiler when its episode is after the viewer; the sentence's own episode is held out of every model. P asks whether the model can tell past plot from future plot, " +
  "which R barely covers (safe Reddit comments are mostly reactions). Mean ROC-AUC over the held-out shows:", "",
  "| Model | R | P | mean | R: spoilers flagged | R: safe flagged | P: future plot flagged | P: past plot flagged | P: recent past plot flagged |", "|---|---:|---:|---:|---:|---:|---:|---:|---:|",
  ...Object.entries(both).map(([n, r]) => `| ${n} | ${f3(mean(r.R))} | ${f3(mean(r.P))} | ${f3((mean(r.R) + mean(r.P)) / 2)} | ` +
    (r.rates ? ["rTPR", "rFPR", "pTPR", "pFPR", "pFPRrecent"].map((k) => f3(mean(r.rates.map((x) => x[k])))).join(" | ") : "– | – | – | – | –") + " |"), "",
  "The flagged columns use the F1-best threshold on the training rows of each fold. Recent past plot = sentences from the episode the viewer just watched or the two before it.", "",
  "## Same recall, less masking of watched plot", "",
  "Each product model's held-out scores pooled over the evaluation shows, read at the recall the 0.4.0 model reaches with its own thresholds. " +
  "This compares rankings at one operating point; the F1-best thresholds above can land at different points.", "",
  "| Model | P: past plot masked at the 0.4.0 future-plot recall | P: recent past plot masked, same threshold | R: safe comments flagged at the 0.4.0 spoiler recall |", "|---|---:|---:|---:|",
  ...matchedRows(), "",
  "## Sensitivity presets", "",
  `Thresholds chosen on the training rows of each fold, rates on the held-out show (means). strict: at least ${PRESET_TARGETS.strictRecall * 100}% of training spoiler tags caught; ` +
  `balanced: F1-best; relaxed: at most ${PRESET_TARGETS.relaxedPastPlot * 100}% of training past-plot sentences masked.`, "",
  "| Model | Preset | R: spoilers flagged | R: safe flagged | P: future plot flagged | P: past plot flagged | P: recent past plot flagged |", "|---|---|---:|---:|---:|---:|---:|",
  ...[BASELINE, FINAL].filter((n, i, a) => a.indexOf(n) === i && both[n]?.presets).flatMap((n) => Object.entries(both[n].presets).map(([preset, rs]) =>
    `| ${n} | ${preset} | ` + ["rTPR", "rFPR", "pTPR", "pFPR", "pFPRrecent"].map((k) => f3(mean(rs.map((x) => x[k])))).join(" | ") + " |")), "",
  "## Final model (fitted on all shows)", "",
  "```", `P(spoiler | s, tau) = sigma(${story.b0.toFixed(3)} + ${story.beta[0].toFixed(3)} * T(s)) * sigma(${future.b0.toFixed(3)} + ` +
    FUTURE_KEYS.map((k, i) => `${future.beta[i].toFixed(3)} * ${EXTENSION_NAME[k]}`).join(" + ") + ")",
  `flag when P > ${finalThreshold.toFixed(3)} (presets: ` + Object.entries(finalPresets).map(([k, v]) => `${k} ${v.toFixed(3)}`).join(", ") + ")",
  `unknown show: P = sigma(${story.b0.toFixed(3)} + ${story.beta[0].toFixed(3)} * T(s)), flag when P > ${textOnlyThreshold.toFixed(3)}`, "```", "",
  `F = SpoilerCore.spoil, U and PN = SpoilerCore.novelty (${FUTURE_KEYS.join(", ")} in the tables above).`, "",
  "Weights per held-out fold (stability check):", "",
  `| Held-out show | a0 | a1 (T) | c0 | ${FUTURE_KEYS.map((k) => `${k}`).join(" | ")} | threshold |`, "|---|---:|---:|---:|" + "---:|".repeat(FUTURE_KEYS.length) + "---:|",
  ...both[FINAL].weights.map((w) => `| ${w.held} | ${w.a[0].toFixed(3)} | ${w.a[1].toFixed(3)} | ${w.c.map((x) => x.toFixed(3)).join(" | ")} | ${w.t.toFixed(3)} |`), "",
  "Cross-check on the 72-row RQ1 implicit-spoiler test set (written examples, not Reddit): " +
  `ROC-AUC T ${f3(rq1Result.T)}, F ${f3(rq1Result.F)}, final model ${f3(rq1Result.P)}; at the shipped threshold it flags ` +
  `${rq1Result.flagged.filter(([f, y]) => f && y).length}/24 spoilers and ${rq1Result.flagged.filter(([f, y]) => f && !y).length}/48 safe rows.`, "",
  "Words (used in at least 20 passages) with the highest spoiler weight log P(w|spoiler)/P(w|safe): " + topTerms.slice(0, 25).map(([t, v]) => `${t} (${v.toFixed(2)})`).join(", ") + ".", "",
  "Words with the lowest: " + topTerms.slice(-15).reverse().map(([t, v]) => `${t} (${v.toFixed(2)})`).join(", ") + ".");
fs.writeFileSync(path.join(here, "results.md"), L.join("\n") + "\n");
console.log(L.join("\n"));
