// Prepare examples using the browser tokenizer and the browser's episode index.
// Use the curated snapshot, not full discussion trees or author metadata.
const fs = require("node:fs");
const friendsRows = require("./friends.cjs");
const path = require("node:path");
const Core = require("../extension/spoiler_core.js");
const { shows } = require("../extension/episode_catalog.json");
require("../extension/spoiler_model.js");
const previous = globalThis.SG_SPOILER_MODEL;
// 4fb2ebd shipped v2. Its 3,820 term weights are identical to the checked-in
// v3 weights. Use the original cutoffs and do not apply v3's abstention rule.
const v2 = { a0: -0.8626, a1: 4.7379, c0: -0.049, c1: 2.8243,
  textOnlyThreshold: 0.2448, threshold: 0.1283 };
const out = path.join(__dirname, "output");
fs.mkdirSync(out, { recursive: true });
const read = file => fs.readFileSync(file, "utf8").trim().split(/\r?\n/);
const units = read(path.join(__dirname, "v4", "reddit.jsonl")).map(JSON.parse);
const series = [...new Set(units.map(u => u.show))].sort();
if (series.includes("friends")) throw Error("Friends must stay independent");
const missing = series.filter(show => !shows[show]);
if (missing.length) {
  throw Error("The v4 snapshot needs catalog entries for " + missing.join(", ") +
    ". The v5 catalog keeps only the focus shows: rerun v4 from tag v4-final, or retrain on data/shows (Phase 2).");
}
const sink = fs.createWriteStream(path.join(out, "transfer.jsonl"));

function makeIndex(show) {
  const { episodes, nicknames } = shows[show];
  return Core.buildIndex(episodes.map(e => ({ number: e.number, text: Core.episodeText(e) })), { aliases: nicknames });
}

function priorMargins(text, index, episode) {
  const tone = Core.languageScore(text, previous.weights);
  const future = Core.spoil(text, index, episode).score;
  return {
    v2Text: Core.spoilerProbability(tone, null, v2) - v2.textOnlyThreshold,
    v2Catalog: Core.spoilerProbability(tone, future, v2) - v2.threshold,
    legacy: Core.scorePassage(text, index, episode, previous) - previous.threshold,
  };
}

function emit(kind, index, row, exclude = -1) {
  const { show, episode, text, label, id } = row;
  const tokens = Core.lexicalTokens(text);
  const timeline = Core.timelineFeatures(text, index, episode, { exclude });
  // The earlier all-show fit can only be compared on the independent case.
  const margins = show === "friends" ? priorMargins(text, index, episode) : {};
  sink.write(JSON.stringify({ kind, show, episode, label, id, text, tokens, timeline, ...margins }) + "\n");
}

// Remove every occurrence of repeated text, including duplicates across shows.
// Collapse whitespace, case and punctuation when computing duplicate keys.
const key = u => Core.styleTokens(u.text).join(" ");
const seen = new Set(), repeated = new Set();
for (const u of units) {
  if (seen.has(key(u))) repeated.add(key(u));
  seen.add(key(u));
}

for (const show of series) {
  const index = makeIndex(show);
  for (const row of units) {
    if (row.show === show && row.episode < index.numbers.at(-1) && !repeated.has(key(row))) emit("R", index, row);
  }
  // Auxiliary task from v4 (research/real at tag v4-final). Hold out the source episode for each query.
  for (const q of [0.25, 0.5, 0.75]) {
    const episode = index.numbers[Math.floor(q * (index.numbers.length - 1))];
    for (const [k, summary] of index.texts.entries()) {
      const sentences = Core.splitSentences(summary, 40);
      const step = Math.max(1, Math.floor(sentences.length / 4));
      for (const text of sentences.filter((_, i) => i % step === 0).slice(0, 4)) {
        emit("P", index, { show, episode, text, label: Number(index.numbers[k] > episode) }, k);
      }
    }
  }
}

if (process.argv.includes("--friends")) {
  const index = makeIndex("friends");
  for (const row of friendsRows()) {
    if (seen.has(key(row))) throw Error("Training overlap on Friends example " + row.id);
    emit(row.kind, index, row);
  }
}
sink.end();
