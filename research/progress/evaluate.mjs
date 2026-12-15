// Offline evaluation of progress-aware spoiler scoring. No browser needed.
//
//   node research/progress/evaluate.mjs
//
// A. Cross-source: models built from Wikipedia summaries; test sentences from the Reddit summaries of the same
//    episodes (a different writer). Nothing is held out, as in real use, where the comment's episode is in the model.
// B. Leave-one-episode-out on Reddit summaries, all 13 shows: each sentence's own episode is removed from the models.
// C. RQ1 implicit-spoiler test set (research/rq1/rq1_synthetic_test.csv), 72 short sentences.
// In A and B a sentence is a spoiler when its episode is after the viewer's progress; three progress points per show.
// Writes research/progress/results.md.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { buildLegacy, legacyScore } from "./legacy_scorer.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../..");
const Core = createRequire(import.meta.url)(path.join(repo, "extension/spoiler_core.js"));
const catalog = JSON.parse(fs.readFileSync(path.join(repo, "extension/episode_catalog.json"), "utf8"));
const SENTENCES_PER_EPISODE = 25, BOOT = 2000;

// ------------------------------------------------------------------ variants
const V = {
  legacyReddit: { name: "0.2.0 scorer, Reddit summaries", legacy: true, sources: ["reddit"] },
  coreReddit: { name: "Core, Reddit summaries", sources: ["reddit"] },
  coreBoth: { name: "Core, Reddit + Wikipedia", sources: ["reddit", "wikipedia"] },
  coreBothNick: { name: "Core, Reddit + Wikipedia + nicknames", sources: ["reddit", "wikipedia"], nicknames: true },
  legacyWiki: { name: "0.2.0 scorer, Wikipedia summaries", legacy: true, sources: ["wikipedia"] },
  coreWiki: { name: "Core, Wikipedia summaries", sources: ["wikipedia"] },
  coreWikiNick: { name: "Core, Wikipedia summaries + nicknames", sources: ["wikipedia"], nicknames: true },
};
const variantsA = [V.legacyWiki, V.coreWiki, V.coreWikiNick];
const variantsB = [V.legacyReddit, V.coreReddit];
const variantsC = [V.legacyReddit, V.coreReddit, V.coreBoth, V.coreBothNick];

function episodesFor(show, sources) {
  return show.episodes
    .map((e) => ({ number: e.number, text: sources.map((s) => e.texts[s]).filter(Boolean).join("\n") }))
    .filter((e) => e.text);
}

const built = new Map();
function scorer(variant, showId) {
  const key = variant.name + "|" + showId;
  if (built.has(key)) return built.get(key);
  const show = catalog.shows[showId];
  const episodes = episodesFor(show, variant.sources);
  let s;
  if (variant.legacy) {
    const model = buildLegacy(episodes);
    s = {
      score: (text, tau, excludeNumber = -1) => legacyScore(text, model, tau, excludeNumber).score,
      decide: (text, tau, excludeNumber = -1) => legacyScore(text, model, tau, excludeNumber).spoiler,
    };
  } else {
    const index = Core.buildIndex(episodes, { aliases: variant.nicknames ? show.nicknames : {} });
    const pos = (n) => index.numbers.indexOf(n);
    s = {
      score: (text, tau, excludeNumber = -1) => Core.spoil(text, index, tau, { exclude: pos(excludeNumber) }).score,
      decide: (text, tau, excludeNumber = -1) => {
        const r = Core.spoil(text, index, tau, { exclude: pos(excludeNumber) });
        return r.tokens >= index.options.minTokens && r.score > Core.threshold(index, tau);
      },
    };
  }
  built.set(key, s);
  return s;
}

// ------------------------------------------------------------------ metrics
function rng(seed) { let x = seed >>> 0; return () => ((x = (x * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
function bootAuc(y, s, n = BOOT) {
  const r = rng(41), vals = [];
  for (let b = 0; b < n; b++) {
    const pos = [], neg = [];
    for (let i = 0; i < y.length; i++) { const k = Math.floor(r() * y.length); (y[k] ? pos : neg).push(s[k]); }
    if (pos.length && neg.length) vals.push(Core.auc(pos, neg));
  }
  vals.sort((a, b) => a - b);
  return [vals[Math.floor(0.025 * vals.length)], vals[Math.floor(0.975 * vals.length)]];
}
const aucOf = (y, s) => Core.auc(s.filter((_, i) => y[i]), s.filter((_, i) => !y[i]));
const f2 = (x) => (Number.isFinite(x) ? x.toFixed(2) : "–");
const f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : "–");
const ranks = (s) => { const o = s.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]); const r = []; o.forEach(([, i], k) => (r[i] = k / (s.length - 1))); return r; };

// ------------------------------------------------------------------ Experiments A and B
function sampleSentences(episodes, source) {
  const out = [];
  for (const e of episodes) {
    const all = Core.splitSentences(e.texts[source], 40);
    const step = Math.max(1, Math.ceil(all.length / SENTENCES_PER_EPISODE));
    all.filter((_, i) => i % step === 0).forEach((text) => out.push({ text, number: e.number }));
  }
  return out;
}

// holdOut: remove each sentence's own episode from the models (experiment B); otherwise score as in real use.
function summaryExperiment(variants, pickEpisodes, holdOut) {
  const rows = [];
  for (const [showId, show] of Object.entries(catalog.shows)) {
    const eps = pickEpisodes(show);
    if (eps.length < 8) continue;
    const taus = [0.25, 0.5, 0.75].map((q) => eps[Math.floor(q * (eps.length - 1))].number);
    const sentences = sampleSentences(eps, "reddit");
    for (const tau of taus) {
      const y = sentences.map((s) => (s.number > tau ? 1 : 0));
      const row = { show: showId, tau, n: sentences.length, spoilers: y.reduce((a, b) => a + b, 0), v: {} };
      for (const variant of variants) {
        const sc = scorer(variant, showId);
        const ex = (s) => (holdOut ? s.number : -1);
        const scores = sentences.map((s) => sc.score(s.text, tau, ex(s)));
        const flags = sentences.map((s) => sc.decide(s.text, tau, ex(s)));
        const tp = flags.filter((f, i) => f && y[i]).length, fp = flags.filter((f, i) => f && !y[i]).length;
        row.v[variant.name] = { auc: aucOf(y, scores), recall: tp / Math.max(1, row.spoilers), fpr: fp / Math.max(1, row.n - row.spoilers) };
      }
      rows.push(row);
      process.stdout.write(".");
    }
  }
  return rows;
}

// ------------------------------------------------------------------ Experiment C
function readCsv(file) {
  const text = fs.readFileSync(file, "utf8").replace(/^﻿/, "");
  const rows = []; let row = [], field = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (c === '"') q = false; else field += c; }
    else if (c === '"') q = true; else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(field); rows.push(row); row = []; field = ""; }
    else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [head, ...body] = rows.filter((r) => r.length > 1);
  return body.map((r) => Object.fromEntries(head.map((h, j) => [h, r[j]])));
}

const SHOW_IDS = { "Breaking Bad": "breaking_bad", "Game of Thrones": "game_of_thrones", "Better Call Saul": "better_call_saul",
  "Stranger Things": "stranger_things", "Attack on Titan": "attack_on_titan", "Arcane": "arcane", "Demon Slayer": "demon_slayer_kimetsu_no_yaiba" };

function experimentC() {
  const test = readCsv(path.join(repo, "research/rq1/rq1_synthetic_test.csv"));
  const y = test.map((r) => Number(r.label));
  const out = { n: test.length, spoilers: y.reduce((a, b) => a + b, 0), variants: {}, categories: {}, coverage: {} };
  const scoresBy = {};
  for (const variant of variantsC) {
    const scores = [], flags = [];
    for (const r of test) {
      const sc = scorer(variant, SHOW_IDS[r.show]);
      scores.push(sc.score(r.text, Number(r.cutoff_episode)));
      flags.push(sc.decide(r.text, Number(r.cutoff_episode)));
    }
    scoresBy[variant.name] = scores;
    const tp = flags.filter((f, i) => f && y[i]).length, fp = flags.filter((f, i) => f && !y[i]).length;
    out.variants[variant.name] = { auc: aucOf(y, scores), ci: bootAuc(y, scores), tp, fp };
    const pct = ranks(scores);
    for (const [i, r] of test.entries()) {
      const key = `${r.challenge_type}|${r.label}`;
      ((out.categories[key] ||= {})[variant.name] ||= []).push(pct[i]);
    }
  }
  // Seen-episode coverage: how many test rows have summaries for both sides of their cutoff, per source set.
  for (const variant of variantsC.slice(1, 3)) {
    out.coverage[variant.name] = test.filter((r) => {
      const eps = episodesFor(catalog.shows[SHOW_IDS[r.show]], variant.sources).map((e) => e.number);
      return eps.some((n) => n <= Number(r.cutoff_episode)) && eps.some((n) => n > Number(r.cutoff_episode));
    }).length;
  }
  // Combination with the progress-agnostic Reddit classifier from RQ1: average of rank percentiles, no tuning.
  const predFile = path.join(repo, "research/rq1/rq1_predictions.csv");
  if (fs.existsSync(predFile)) {
    const preds = readCsv(predFile);
    const col = "Reddit only :: Logistic Regression (SGD) :: score";
    if (preds.length === test.length && col in preds[0]) {
      const cls = preds.map((p) => Number(p[col]));
      const best = variantsC.at(-1).name;
      const combo = ranks(cls).map((r, i) => (r + ranks(scoresBy[best])[i]) / 2);
      out.classifier = { auc: aucOf(y, cls), ci: bootAuc(y, cls) };
      out.combined = { name: `${best} + Reddit classifier (rank average)`, auc: aucOf(y, combo), ci: bootAuc(y, combo) };
    }
  }
  return out;
}

// ------------------------------------------------------------------ report
const A = summaryExperiment(variantsA, (show) => show.episodes.filter((e) => e.texts.reddit && e.texts.wikipedia), false);
const B = summaryExperiment(variantsB, (show) => show.episodes.filter((e) => e.texts.reddit), true);
const C = experimentC();
console.log();
const mean = (xs) => { const v = xs.filter(Number.isFinite); return v.reduce((a, b) => a + b, 0) / v.length; };

function summaryTables(rows, variants) {
  const names = variants.map((v) => v.name);
  return [
    "| Variant | Mean AUC | Mean recall | Mean false-positive rate |", "|---|---:|---:|---:|",
    ...names.map((n) => `| ${n} | ${f3(mean(rows.map((r) => r.v[n].auc)))} | ${f2(mean(rows.map((r) => r.v[n].recall)))} | ${f2(mean(rows.map((r) => r.v[n].fpr)))} |`),
    "", "<details><summary>AUC per show and progress point</summary>", "",
    "| Show | Watched up to | Sentences (spoilers) | " + names.join(" | ") + " |", "|---|---:|---:|" + "---:|".repeat(names.length),
    ...rows.map((r) => `| ${r.show} | ${r.tau} | ${r.n} (${r.spoilers}) | ` + names.map((n) => f3(r.v[n].auc)).join(" | ") + " |"),
    "", "</details>", "",
  ];
}

const namesC = variantsC.map((v) => v.name);
const L = [
  "# Progress-aware spoiler scoring: offline evaluation", "",
  "Generated by `node research/progress/evaluate.mjs`.", "",
  "- **0.2.0 scorer**: the scorer shipped in SpoilerGuard 0.2.0 (`legacy_scorer.mjs`).",
  "- **Core**: `extension/spoiler_core.js`: past/future unigram language models with additive smoothing (alpha 0.5), words unseen in the summaries ignored, " +
  "and a per-progress threshold (90th percentile of held-out scores of sentences from episodes already watched).",
  "- **Wikipedia**: Wikipedia episode summaries, which also fill the episodes missing from the Reddit summary dataset.",
  "- **nicknames**: fan nicknames expanded to canonical names before scoring (`sources/aliases.json`).", "",
  "Recall and false-positive rate use each scorer's own decision rule. AUC is threshold-free.", "",
  "## A. Wikipedia model, Reddit summary sentences", "",
  `${A.length} show × progress points; shows with both sources (${new Set(A.map((r) => r.show)).size}). Models are built from Wikipedia summaries; ` +
  `test sentences are up to ${SENTENCES_PER_EPISODE} per episode from the Reddit summaries of the same episodes. Nothing is held out.`, "",
  ...summaryTables(A, variantsA),
  "## B. Leave-one-episode-out on Reddit summaries", "",
  `${B.length} show × progress points across all ${new Set(B.map((r) => r.show)).size} shows. Each sentence's own episode is removed from the models; ` +
  "past/future lengths are kept at full size so that they do not reveal which side the sentence came from.", "",
  ...summaryTables(B, variantsB),
  "## C. RQ1 implicit-spoiler test set", "",
  `${C.n} short sentences (${C.spoilers} spoilers), each with a show and the viewer's last watched episode.`, "",
  "Rows whose show has summaries on both sides of the cutoff: " + Object.entries(C.coverage).map(([k, v]) => `${k}: ${v}/${C.n}`).join("; ") + ".", "",
  "| Variant | ROC-AUC [95% CI] | Flagged spoilers (TP) | Flagged safe rows (FP) |", "|---|---|---:|---:|",
  ...namesC.map((n) => { const v = C.variants[n]; return `| ${n} | ${f3(v.auc)} [${f2(v.ci[0])}, ${f2(v.ci[1])}] | ${v.tp}/${C.spoilers} | ${v.fp}/${C.n - C.spoilers} |`; }),
];
if (C.classifier) L.push(
  `| Reddit-only logistic regression (RQ1, ignores progress) | ${f3(C.classifier.auc)} [${f2(C.classifier.ci[0])}, ${f2(C.classifier.ci[1])}] | – | – |`,
  `| ${C.combined.name} | ${f3(C.combined.auc)} [${f2(C.combined.ci[0])}, ${f2(C.combined.ci[1])}] | – | – |`);
L.push("", "Mean rank percentile by challenge type (higher = scored as more spoiler-like):", "",
  "| Challenge type | Label | " + namesC.join(" | ") + " |", "|---|---|" + "---:|".repeat(namesC.length),
  ...Object.entries(C.categories).sort((a, b) => b[0].split("|")[1] - a[0].split("|")[1] || a[0].localeCompare(b[0]))
    .map(([k, v]) => { const [typ, lab] = k.split("|"); return `| ${typ} | ${lab === "1" ? "spoiler" : "safe"} (n=${v[namesC[0]].length}) | ` + namesC.map((n) => f2(mean(v[n]))).join(" | ") + " |"; }),
  "", "## Caveats", "",
  "- A and B test sentences written in summary style; real comments are shorter and less literal, which C probes.",
  "- C has 24 spoilers, so intervals are wide. The nickname list was written after the C sentences had been read, so its gain on C is an optimistic estimate.",
  "- The rank-average combination has no tuned weights, but both inputs were scored on the same 72 rows.");
fs.writeFileSync(path.join(here, "results.md"), L.join("\n") + "\n");
console.log(L.join("\n"));
